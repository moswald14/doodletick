// SPDX-License-Identifier: GPL-3.0-only
// Build-time only. Runtime voice synthesis never downloads or installs anything.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(fileURLToPath(import.meta.url));
const assets = JSON.parse(await readFile(path.join(root, 'assets.json'), 'utf8'));
const maxDownload = 64 * 1024 * 1024;
async function digest(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}
async function dispose(directory) {
  if (path.dirname(directory) !== path.resolve(tmpdir()) || !path.basename(directory).startsWith('keeper-jazz-voice-install-')) throw Error('Unsafe temporary voice directory.');
  await rm(directory, {
    recursive: true,
    force: true
  });
}
function tar(args) {
  return new Promise((resolve, reject) =>{
    const child = spawn('tar', args, {
      shell: false,
      windowsHide: true,
      stdio: [
        'ignore',
        'pipe',
        'pipe'
      ]
    });
    let output = '', size = 0, finished = false;
    const finish = (error) =>{
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (error) {
        child.kill('SIGKILL');
        reject(error);
      } else resolve(output);
    };
    const timer = setTimeout(() =>finish(Error('Voice archive extraction timed out.')), 30000);
    child.on('error', () =>finish(Error('The build needs tar and bzip2 to unpack the pinned voice.')));
    child.stdout.on('data', (chunk) =>{
      size += chunk.length;
      if (size > 1024 * 1024) finish(Error('Voice archive inventory is too large.'));
      else output += chunk;
    });
    child.stderr.on('data', (chunk) =>{
      size += chunk.length;
      if (size > 1024 * 1024) finish(Error('Voice archive diagnostics are too large.'));
    });
    child.on('close', (code) =>finish(code === 0 ? null : Error('The pinned voice archive could not be unpacked.')));
  });
}
async function archive(asset, temporary, cache) {
  let filename = path.join(temporary, asset.file);
  if (cache) {
    const candidate = path.join(cache, asset.file), info = await lstat(candidate).catch((error) =>{
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (info) {
      if (!info.isFile() || info.isSymbolicLink() || info.size > maxDownload) throw Error('Invalid cached voice archive.');
      filename = candidate;
    }
  }
  if (filename.startsWith(temporary + path.sep)) {
    const response = await fetch(asset.url, {
      signal: AbortSignal.timeout(120000)
    });
    if (!response.ok) throw Error('The pinned voice download is unavailable.');
    const file = await open(filename, 'wx', 0o600);
    let size = 0;
    try {
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > maxDownload) throw Error('The pinned voice download exceeds its bound.');
        await file.writeFile(chunk);
      }
    } finally {
      await file.close();
    }
  }
  if (await digest(filename) !== asset.sha256) throw Error('Voice archive SHA256 mismatch: ' + asset.file);
  return filename;
}
async function unpack(filename, directory) {
  const names = (await tar([
    '-tjf',
    filename
  ])).split(/\r?\n/).filter(Boolean);
  if (!names.length || names.length > 5000 || names.some((name) =>name.startsWith('/') || name.includes('\\') || name.split('/').includes('..') || /^[a-z]:/i.test(name))) throw Error('Unsafe pinned voice archive path.');
  const prefixes = new Set(names.map((name) =>name.split('/')[0]));
  if (prefixes.size !== 1) throw Error('Unexpected voice archive layout.');
  await mkdir(directory);
  await tar([
    '-xjf',
    filename,
    '--strip-components=1',
    '--no-same-owner',
    '--no-same-permissions',
    '-C',
    directory
  ]);
  const actualRoot = await realpath(directory);
  let count = 0, size = 0;
  async function check(folder) {
    for (const entry of (await readdir(folder, {
      withFileTypes: true
    }))) {
      if (++count > 5000) throw Error('Voice archive contains too many files.');
      const filename = path.join(folder, entry.name), info = await lstat(filename);
      if (info.isSymbolicLink()) {
        const target = await realpath(filename);
        if (target !== actualRoot && !target.startsWith(actualRoot + path.sep)) throw Error('Voice archive link escapes its root.');
      } else if (info.isDirectory()) await check(filename);
      else if (info.isFile()) {
        size += info.size;
        if (size > 400 * 1024 * 1024) throw Error('Unpacked voice exceeds its bound.');
      } else throw Error('Unsupported voice archive member.');
    }
  }
  await check(directory);
}
export async function installJazzVoice({ arch, output, cache } = {}) {
  if (!Object.hasOwn(assets.engines, arch) || typeof output !== 'string' || !output) throw Error('Choose amd64, aarch64 or the win-x64 development canary.');
  output = path.resolve(output);
  cache = cache ? path.resolve(cache) : null;
  if (await lstat(output).catch((error) =>{
    if (error.code !== 'ENOENT') throw error;
    return null;
  })) throw Error('Voice destination already exists; preserve it and build into a fresh directory.');
  const temporary = path.resolve(await mkdtemp(path.join(tmpdir(), 'keeper-jazz-voice-install-')));
  try {
    const engine = assets.engines[arch];
    const modelArchive = await archive(assets.model, temporary, cache);
    const engineArchive = await archive(engine, temporary, cache);
    const extractedEngine = path.join(temporary, 'engine');
    const model = path.join(temporary, 'model');
    const staging = path.join(temporary, 'runtime');
    await unpack(engineArchive, extractedEngine);
    await unpack(modelArchive, model);
    await mkdir(staging);
    await mkdir(path.join(staging, 'engine', 'bin'), {
      recursive: true
    });
    const binary = 'sherpa-onnx-offline-tts' + (engine.platform === 'win32' ? '.exe' : '');
    await cp(path.join(extractedEngine, 'bin', binary), path.join(staging, 'engine', 'bin', binary));
    await chmod(path.join(staging, 'engine', 'bin', binary), 0o755);
    if (engine.platform === 'win32') {
      for (const name of await readdir(path.join(extractedEngine, 'bin'))) {
        if (name.endsWith('.dll')) {
          await cp(path.join(extractedEngine, 'bin', name), path.join(staging, 'engine', 'bin', name));
        }
      }
    } else await cp(path.join(extractedEngine, 'lib'), path.join(staging, 'engine', 'lib'), {
      recursive: true,
      verbatimSymlinks: true
    });
    // Preserve upstream legal files or directories supplied at the archive root.
    for (const name of await readdir(extractedEngine)) {
      if (/^(?:licen[cs]es?|copying|notices?)(?:\.|$)/i.test(name)) {
        await cp(path.join(extractedEngine, name), path.join(staging, 'engine', name), {
          recursive: true,
          verbatimSymlinks: true
        });
      }
    }
    await rename(model, path.join(staging, 'model'));
    await cp(path.join(root, 'NOTICES.md'), path.join(staging, 'NOTICES.md'));
    await mkdir(path.join(staging, 'source'));
    for (const source of assets.sources) {
      await cp(await archive(source, temporary, cache), path.join(staging, 'source', source.file));
    }
    await cp(path.join(root, 'assets.json'), path.join(staging, 'source', 'assets.json'));
    const critical = [
      'engine/bin/' + binary,
      'model/en_US-joe-medium.onnx',
      'model/tokens.txt',
      'model/en_US-joe-medium.onnx.json'
    ];
    const files = {};
    for (const name of critical) {
      files[name] = await digest(path.join(staging, name));
    }
    const manifest = {
      format: 'doodle-jazz-piper-runtime-v1',
      engineVersion: assets.engineVersion,
      model: 'Piper Joe',
      platform: engine.platform,
      architecture: engine.architecture,
      engineArchiveSha256: engine.sha256,
      modelArchiveSha256: assets.model.sha256,
      files
    };
    await writeFile(path.join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    await mkdir(path.dirname(output), {
      recursive: true
    });
    // Copy across build filesystems into a fresh destination that never held user state.
    await cp(staging, output, {
      recursive: true,
      verbatimSymlinks: true,
      errorOnExist: true,
      force: false
    });
    console.log(JSON.stringify({
      voice: 'Piper Joe',
      engine: assets.engineVersion,
      arch,
      modelSha256: assets.model.sha256
    }));
    return manifest;
  } finally {
    await dispose(temporary);
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const options = {};
  for (let index = 2; index < process.argv.length; index += 2) {
    const name = process.argv[index];
    if (![
      '--arch',
      '--output',
      '--cache'
    ].includes(name) || !process.argv[index + 1]) throw Error('Usage: install.mjs --arch amd64|aarch64 --output DIRECTORY [--cache DIRECTORY]');
    options[name.slice(2)] = process.argv[index + 1];
  }
  await installJazzVoice(options);
}
