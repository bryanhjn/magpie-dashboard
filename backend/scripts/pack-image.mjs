#!/usr/bin/env node
// Rebuild magpie-watch.tar without a Docker daemon.
// Takes an existing image tar as the base, replaces its app layer with a staged
// /app tree, then rewrites the manifest.
//
//   node backend/scripts/pack-image.mjs --base magpie-watch.tar --out magpie-watch.tar
//   node backend/scripts/pack-image.mjs --base magpie-watch.tar --out web.tar \
//     --tag magpie-dashboard-web:local --stage .tmp-web --cmd node --cmd server.mjs \
//     --port 3481
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoDir = path.resolve(backendDir, '..');

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name);
  return index === -1 ? fallback : process.argv[index + 1];
}

const baseTar = path.resolve(arg('base', path.join(repoDir, 'magpie-watch.tar')));
const outTar = path.resolve(arg('out', baseTar));
const tag = arg('tag', 'magpie-watch:local');
const stageDir = arg('stage', '');

function args(name) {
  const values = [];
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] === '--' + name && index + 1 < process.argv.length) values.push(process.argv[index + 1]);
  }
  return values;
}

function pairs(name) {
  return args(name).map((item) => {
    const at = item.indexOf('=');
    if (at <= 0) throw new Error('--' + name + ' expects key=value: ' + item);
    return [item.slice(0, at), item.slice(at + 1)];
  });
}

const cmd = args('cmd');
const workdir = arg('workdir', '');
const user = arg('user', '');
const ports = args('port');
const envPairs = pairs('env');
const labelPairs = pairs('label');

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(command + ' ' + args.join(' ') + ' failed');
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function tarHeader(name, size, mtime) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write(Math.floor(mtime / 1000).toString(8).padStart(11, '0') + '\0', 136, 12, 'ascii');
  header.write('        ', 148, 8, 'ascii');
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return header;
}

// Windows 文件名不能带冒号，docker save 的配置文件名却必须叫 sha256:<digest>。
// 所以这里直接写 tar 流，不经过文件系统。
function writeImageTar(outputPath, entries) {
  const fd = fs.openSync(outputPath, 'w');
  try {
    const mtime = Date.now();
    const buffer = Buffer.alloc(1 << 20);
    for (const { name, file } of entries) {
      const size = fs.statSync(file).size;
      fs.writeSync(fd, tarHeader(name, size, mtime));
      const input = fs.openSync(file, 'r');
      try {
        let left = size;
        while (left > 0) {
          const read = fs.readSync(input, buffer, 0, Math.min(buffer.length, left), null);
          if (read === 0) throw new Error('short read: ' + file);
          fs.writeSync(fd, buffer, 0, read);
          left -= read;
        }
      } finally {
        fs.closeSync(input);
      }
      const padding = (512 - (size % 512)) % 512;
      if (padding) fs.writeSync(fd, Buffer.alloc(padding));
    }
    fs.writeSync(fd, Buffer.alloc(1024));
  } finally {
    fs.closeSync(fd);
  }
}

if (!fs.existsSync(baseTar)) throw new Error('base image tar not found: ' + baseTar);

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-watch-pack-'));
try {
  const imageDir = path.join(workDir, 'image');
  const rootDir = path.join(workDir, 'root');
  fs.mkdirSync(imageDir);
  fs.mkdirSync(path.join(rootDir, 'app'), { recursive: true });

  run('tar', ['-xf', baseTar, '-C', imageDir]);

  const manifestPath = path.join(imageDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const entry = manifest[0];
  const oldLayer = entry.Layers[entry.Layers.length - 1];

  if (stageDir) {
    fs.cpSync(path.resolve(stageDir), path.join(rootDir, 'app'), { recursive: true });
  } else {
    fs.mkdirSync(path.join(rootDir, 'app', 'src'), { recursive: true });
    fs.copyFileSync(path.join(backendDir, 'package.json'), path.join(rootDir, 'app', 'package.json'));
    for (const name of fs.readdirSync(path.join(backendDir, 'src'))) {
      if (!name.endsWith('.js')) continue;
      fs.copyFileSync(path.join(backendDir, 'src', name), path.join(rootDir, 'app', 'src', name));
    }
  }

  const layerTar = path.join(workDir, 'layer.tar');
  run('tar', ['-cf', layerTar, '-C', rootDir, 'app']);
  const layerDiffId = sha256(fs.readFileSync(layerTar));
  const layerGz = path.join(workDir, oldLayer);
  fs.writeFileSync(layerGz, zlib.gzipSync(fs.readFileSync(layerTar), { level: 9 }));
  const layerName = sha256(fs.readFileSync(layerGz)) + '.tar.gz';

  const configName = entry.Config.slice('sha256:'.length);
  const configPath = path.join(imageDir, 'sha256_' + configName);
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  config.rootfs.diff_ids[config.rootfs.diff_ids.length - 1] = 'sha256:' + layerDiffId;
  config.created = new Date().toISOString();
  if (cmd.length > 0) config.config.Cmd = cmd;
  if (workdir) config.config.WorkingDir = workdir;
  if (user) config.config.User = user;
  if (ports.length > 0) {
    config.config.ExposedPorts = Object.fromEntries(ports.map((port) => [port + '/tcp', {}]));
  }
  if (envPairs.length > 0) {
    const kept = new Map(config.config.Env.map((item) => {
      const at = item.indexOf('=');
      return [item.slice(0, at), item.slice(at + 1)];
    }));
    for (const [key, value] of envPairs) kept.set(key, value);
    config.config.Env = [...kept].map(([key, value]) => key + '=' + value);
  }
  if (labelPairs.length > 0) {
    config.config.Labels = { ...(config.config.Labels || {}), ...Object.fromEntries(labelPairs) };
  }
  const lastHistory = config.history[config.history.length - 1];
  lastHistory.created = config.created;
  lastHistory.created_by = 'COPY ' + (stageDir ? path.basename(path.resolve(stageDir)) : 'package.json') + ' ./ # buildkit';
  lastHistory.comment = 'buildkit.dockerfile.v0';

  const configText = JSON.stringify(config);
  const configDigest = sha256(Buffer.from(configText));
  fs.rmSync(configPath);
  fs.writeFileSync(path.join(imageDir, 'sha256_' + configDigest), configText);

  fs.rmSync(path.join(imageDir, oldLayer));
  fs.renameSync(layerGz, path.join(imageDir, layerName));

  entry.Config = 'sha256:' + configDigest;
  entry.Layers[entry.Layers.length - 1] = layerName;
  entry.RepoTags = [tag];
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));

  writeImageTar(outTar, [
    { name: 'manifest.json', file: manifestPath },
    { name: 'sha256:' + configDigest, file: path.join(imageDir, 'sha256_' + configDigest) },
    ...entry.Layers.map((layer) => ({ name: layer, file: path.join(imageDir, layer) })),
  ]);

  console.log('wrote ' + outTar);
  console.log('tag ' + tag);
  console.log('app layer ' + layerName);
} finally {
  fs.rmSync(workDir, { recursive: true, force: true });
}
