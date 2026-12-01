// Copyright © 2026 moswald14 and contributors. GPL-3.0-only.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdtemp, open, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
export const JAZZ_VOICE_MAX_TEXT = 900;
export const JAZZ_VOICE_MAX_SECONDS = 60;
export const JAZZ_VOICE_SAMPLE_RATE = 48000;
export const JAZZ_VOICE_CHANNELS = 2;
const MAX_PCM_BYTES = JAZZ_VOICE_SAMPLE_RATE * JAZZ_VOICE_CHANNELS * 2 * JAZZ_VOICE_MAX_SECONDS;
const MAX_WAV_BYTES = 4 * 1024 * 1024, MAX_QUEUE = 2;
const SPEECH_ARGS = Object.freeze(['--stdin', '--stdout', '-v', 'en-us', '-s', '165', '-p', '42', '-a', '100']);
const PCM_ARGS = Object.freeze(['-hide_banner', '-loglevel', 'error', '-nostdin', '-threads', '1', '-protocol_whitelist', 'pipe', '-f', 'wav', '-i', 'pipe:0', '-vn', '-sn', '-dn', '-acodec', 'pcm_s16le', '-ar', '48000', '-ac', '2', '-f', 's16le', 'pipe:1']);
const failure = (code, message) => Object.assign(Error(message), { code });
const PIPER_SHORT_TIMEOUT_MS = 30_000, PIPER_MAX_TIMEOUT_MS = 90_000;
const PIPER_FALLBACK_MESSAGES = Object.freeze({
  PIPER_UNAVAILABLE: 'Piper Joe could not load its local voice files.',
  PIPER_TIMEOUT: 'Piper Joe took too long to prepare this announcement.',
  PIPER_LIMIT: 'Piper Joe exceeded the announcement length limit.',
  PIPER_FAILED: 'Piper Joe could not generate this announcement.'
});
const PIPER_MODEL_SHA = '644527f29eca0ada5595d7b6e4daf6388f5ac0c4870b4d42996a6687fcefeb37';
const PIPER_ENGINES = Object.freeze({
  'linux:x64': '58cc7d360fdedf9702954e8b585eb400bbee8668484bf25e4461d5d22ba439d8',
  'linux:arm64': '3a11e89b5a12cd1f8809e385087df7194e8463ab240cf530e5d7cc6d7b27fae7',
  'win32:x64': '57a481556035de027fde407088a72f1cbadf363361f345c11e405dab637658c8'
});
function validatePiperWav(wav) {
  if (!Buffer.isBuffer(wav)
    || wav.length < 46
    || wav.length > MAX_WAV_BYTES
    || wav.toString('ascii', 0, 4) !== 'RIFF'
    || wav.toString('ascii', 8, 16) !== 'WAVEfmt '
    || wav.readUInt32LE(16) !== 16
    || wav.readUInt16LE(20) !== 1
    || wav.readUInt16LE(22) !== 1
    || wav.readUInt32LE(24) !== 22050
    || wav.readUInt16LE(34) !== 16
    || wav.toString('ascii', 36, 40) !== 'data'
    || wav.readUInt32LE(40) !== wav.length - 44
    || (wav.length - 44) % 2) {
    throw failure('VOICE_INVALID_AUDIO', 'Invalid Piper audio.');
  }
  if ((wav.length - 44) / (22050 * 2) > JAZZ_VOICE_MAX_SECONDS) throw failure('VOICE_OUTPUT_LIMIT', 'The complete voice clip exceeds its limit.');
}
/** Fixed bundled CLI only. The optional directory/spawn arguments support
 * disposable canaries; browser requests never choose a program, path or model.
 */
export function createPiperSpeech({
  directory = fileURLToPath(new URL('./jazz-voice-runtime/', import.meta.url)),
  spawnImpl = spawn,
  platform = process.platform,
  architecture = process.arch,
  temporaryRoot = tmpdir()
} = {}) {
  directory = path.resolve(directory);
  temporaryRoot = path.resolve(temporaryRoot);
  let checked;
  const binary = 'engine/bin/sherpa-onnx-offline-tts' + (platform === 'win32' ? '.exe' : '');
  async function verify() {
    if (!checked) checked = (async () =>{
      const manifestPath = path.join(directory, 'manifest.json');
      const info = await lstat(manifestPath);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 16000) throw Error('Invalid voice manifest.');
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      if (manifest.format !== 'doodle-jazz-piper-runtime-v1'
        || manifest.engineVersion !== '1.13.6'
        || manifest.model !== 'Piper Joe'
        || manifest.platform !== platform
        || manifest.architecture !== architecture
        || manifest.modelArchiveSha256 !== PIPER_MODEL_SHA
        || manifest.engineArchiveSha256 !== PIPER_ENGINES[platform + ':' + architecture]) {
        throw Error('Unsupported voice bundle.');
      }
      for (const name of [
        binary,
        'model/en_US-joe-medium.onnx',
        'model/tokens.txt',
        'model/en_US-joe-medium.onnx.json'
      ]) {
        const filename = path.join(directory, name);
        const info = await lstat(filename);
        if (!info.isFile() || info.isSymbolicLink() || info.size > 80 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(manifest.files?.[name] || '')) throw Error('Invalid voice file.');
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(filename)) {
          hash.update(chunk);
        }
        if (hash.digest('hex') !== manifest.files[name]) throw Error('Damaged voice bundle.');
      }
      const data = await lstat(path.join(directory, 'model', 'espeak-ng-data'));
      if (!data.isDirectory() || data.isSymbolicLink()) throw Error('Missing phonemization data.');
    })().catch(() =>{
      checked = null;
      throw failure('PIPER_UNAVAILABLE', 'The bundled Piper Joe voice is unavailable.');
    });
    return checked;
  }
  return async (text, { signal = new AbortController().signal, timeoutMs = PIPER_SHORT_TIMEOUT_MS } = {}) => {
    if (typeof text !== 'string' || text.length > JAZZ_VOICE_MAX_TEXT) throw failure('VOICE_INVALID_AUDIO', 'Invalid voice text.');
    if (signal?.aborted) throw failure('ABORT_ERR', 'Voice cancelled.');
    await verify();
    if (signal?.aborted) throw failure('ABORT_ERR', 'Voice cancelled.');
    const temporary = path.resolve(await mkdtemp(path.join(temporaryRoot, 'keeper-jazz-voice-')));
    const output = path.join(temporary, 'speech.wav');
    let child, closed = false, closePromise = Promise.resolve();
    try {
      const file = await open(output, 'wx', 0o600);
      await file.close();
      const env = {
        OMP_NUM_THREADS: '1',
        OPENBLAS_NUM_THREADS: '1'
      };
      for (const name of [
        'SystemRoot',
        'TEMP',
        'TMP'
      ]) {
        if (process.env[name]) env[name] = process.env[name];
      }
      if (platform === 'linux') env.LD_LIBRARY_PATH = path.join(directory, 'engine', 'lib');
      const args = [
        '--print-args=false',
        '--debug=false',
        '--provider=cpu',
        '--num-threads=1',
        '--tts-max-num-sentences=1',
        '--speed=1',
        '--vits-model=' + path.join(directory, 'model', 'en_US-joe-medium.onnx'),
        '--vits-tokens=' + path.join(directory, 'model', 'tokens.txt'),
        '--vits-data-dir=' + path.join(directory, 'model', 'espeak-ng-data'),
        '--output-filename=' + output,
        // A leading space prevents option parsing when a sentence begins with a hyphen.
        ' ' + text
      ];
      const start = (command, argv, options) =>{
        child = spawnImpl(command, argv, options);
        closePromise = new Promise((resolve) =>child.once('close', () =>{
            closed = true;
            resolve();
          }));
        return child;
      };
      await runBoundedProcess(path.join(directory, binary), args, {
        input: Buffer.alloc(0),
        maxOutputBytes: 65536,
        timeoutMs,
        signal,
        spawnImpl: start,
        processEnv: env
      });
      const info = await lstat(output);
      if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_WAV_BYTES) throw failure('VOICE_OUTPUT_LIMIT', 'Voice output exceeds its limit.');
      const wav = await readFile(output);
      validatePiperWav(wav);
      return wav;
    } finally {
      if (child && !closed) {
        child.kill('SIGKILL');
        let timer;
        await Promise.race([
          closePromise,
          new Promise((resolve) =>{
            timer = setTimeout(resolve, 1500);
          })
        ]);
        clearTimeout(timer);
      }
      if (path.dirname(temporary) !== temporaryRoot || !path.basename(temporary).startsWith('keeper-jazz-voice-')) throw Error('Invalid temporary voice path.');
      await rm(temporary, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 50
      });
    }
  };
}

function executables(command, platform) {
  if (!['espeak-ng', 'ffmpeg'].includes(command)) throw Error('Invalid voice tool.');
  const candidates = [command];
  if (platform === 'linux') candidates.push('/usr/bin/' + command);
  if (platform === 'win32' && command === 'espeak-ng') {
    // Official MSI install roots only. Do not scan user folders, the registry or
    // accept an executable/argument path from an announcement or HTTP request.
    for (const root of [process.env.ProgramFiles || 'C:\\Program Files', process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)']) {
      if (/^[a-z]:\\/i.test(root) && !root.split(/[\\/]/).includes('..')) candidates.push(path.win32.join(root, 'eSpeak NG', 'espeak-ng.exe'));
    }
  }
  return [...new Set(candidates)];
}

async function runVoiceTool(command, args, options, platform) {
  let missing;
  for (const candidate of executables(command, platform)) {
    try { return await runBoundedProcess(candidate, args, options); }
    catch (error) { if (error?.code !== 'ENOENT') throw error; missing = error; }
  }
  throw missing;
}

function diagnostic(error, stage) {
  const speech = stage === 'speech', name = speech ? 'eSpeak NG' : 'FFmpeg', prefix = speech ? 'SPEECH' : 'ENCODER';
  if (error?.code === 'ENOENT') return { code: prefix + '_NOT_FOUND',
    message: name + ' was not found by this Keeper. Install it on the host and restart Keeper, then test voice again. In Home Assistant, update or rebuild the app.' };
  if (['EACCES', 'EPERM'].includes(error?.code)) return { code: prefix + '_NOT_EXECUTABLE',
    message: name + ' is installed but this Keeper cannot start it. Check its permissions or reinstall the Keeper audio tools, then test voice again.' };
  if (error?.code === 'ETIMEDOUT') return { code: prefix + '_TIMEOUT', message: name + ' took too long to finish this announcement. Test voice again; music can continue without voice.' };
  if (error?.code === 'VOICE_INVALID_AUDIO') return { code: prefix + '_INVALID_AUDIO', message: name + ' returned unusable speech audio. Reinstall the Keeper audio tools, then test voice again.' };
  return { code: prefix + '_FAILED', message: speech ? 'eSpeak NG could not make this announcement. Check its English voice data or reinstall the Keeper audio tools, then test voice again.' : 'FFmpeg could not convert this announcement. Reinstall the Keeper audio tools, then test voice again.' };
}

function runBoundedProcess(command, args, { input, maxOutputBytes, timeoutMs, signal, spawnImpl = spawn, processEnv }) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(failure('ABORT_ERR', 'Voice cancelled.')); return; }
    let child, timer, finished = false, bytes = 0, stderrBytes = 0; const chunks = [];
    const finish = (error, output) => {
      if (finished) return; finished = true; clearTimeout(timer); signal.removeEventListener('abort', abort);
      if (error) { child?.kill('SIGKILL'); reject(error); } else resolve(output);
    };
    const abort = () => finish(failure('ABORT_ERR', 'Voice cancelled.'));
    try { child = spawnImpl(command, [...args], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], ...(processEnv ? { env: processEnv } : {}) }); }
    catch (error) { finish(error); return; }
    child.on('error', error => finish(error));
    child.stdin.on('error', error => finish(error));
    child.stdout.on('error', error => finish(error));
    child.stderr.on('error', error => finish(error));
    child.stdout.on('data', chunk => { if (finished) return; bytes += chunk.length; if (bytes > maxOutputBytes) finish(Error('Voice output too large.')); else chunks.push(chunk); });
    child.stderr.on('data', chunk => { stderrBytes += chunk.length; if (stderrBytes > 8192) finish(Error('Voice diagnostics too large.')); });
    child.on('close', code => { if (finished) return; if (code === 0) finish(null, Buffer.concat(chunks, bytes)); else finish(failure('VOICE_PROCESS_FAILED', 'The local voice process failed.')); });
    signal.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => finish(failure('ETIMEDOUT', 'Voice synthesis timed out.')), timeoutMs);
    try { child.stdin.end(input); } catch (error) { finish(error); }
  });
}

/** Offline English announcer. Creation and status() never spawn a process.
 * The engine controls opt-in, fixed announcement text and the music ducking.
 * Executor injection is for tests; executable names and arguments are not user
 * options. Piper uses one owned temporary WAV; conversion remains pipe-only.
 * No shell, URLs, API keys or browser speech engine are used.
 */
export class JazzVoice {
  constructor({ executor, spawnImpl = spawn, timeoutMs = 12000, platform = process.platform, now = Date.now, piperSpeech, piperTimeoutMs } = {}) {
    if ((executor !== undefined && typeof executor !== 'function') || typeof spawnImpl !== 'function' || typeof now !== 'function' || typeof platform !== 'string'
      || (piperSpeech !== undefined && piperSpeech !== false && typeof piperSpeech !== 'function')
      || (piperTimeoutMs !== undefined && (!Number.isFinite(piperTimeoutMs) || piperTimeoutMs < 1 || piperTimeoutMs > PIPER_MAX_TIMEOUT_MS))
      || !Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw Error('Invalid voice options.');
    this.executor = executor || ((command, args, options) => runVoiceTool(command, args, { ...options, spawnImpl }, platform));
    this.timeoutMs = timeoutMs; this.queue = []; this.current = null; this.closed = false; this.available = null; this.error = '';
    this.now = now; this.attempts = 0; this.lastAttemptAt = null; this.lastSuccessAt = null; this.currentStage = null; this.errorCode = null;
    this.piperSpeech = piperSpeech === false ? null : piperSpeech || (spawnImpl === spawn && !executor ? createPiperSpeech() : null);
    this.piperTimeoutMs = piperTimeoutMs;
    this.pendingPiper = new Set();
    this.model = 'Piper Joe';
    this.fallback = '';
    this.fallbackCode = null;
  }
  // Success means stereo PCM was synthesized, not that a listener heard it.
  status() { return { available: this.available, busy: this.current !== null, queued: this.queue.length, error: this.error,
    errorCode: this.errorCode, attempts: this.attempts, lastAttemptAt: this.lastAttemptAt, lastSuccessAt: this.lastSuccessAt, currentStage: this.currentStage,
    model: this.model, preferredModel: 'Piper Joe', fallback: this.fallback, fallbackCode: this.fallbackCode }; }
  timestamp() { try { const value = this.now(); return Number.isSafeInteger(value) && value >= 0 ? value : null; } catch { return null; } }
  synthesize(value) {
    // Newlines/control and bidi markers cannot alter spoken control messages.
    if (this.closed || typeof value !== 'string' || value.length > JAZZ_VOICE_MAX_TEXT || this.queue.length >= MAX_QUEUE) return Promise.resolve(null);
    const text = value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return Promise.resolve(null);
    return new Promise(resolve => { this.queue.push({ text, resolve }); this.drain(); });
  }
  async stage(command, args, input, maxOutputBytes, signal, executor = this.executor, timeoutMs = this.timeoutMs) {
    let timer, onAbort;
    try {
      const output = await Promise.race([
        executor(command, [...args], { input, maxOutputBytes, timeoutMs, signal }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(failure('ETIMEDOUT', 'Voice synthesis timed out.')), timeoutMs); }),
        new Promise((_, reject) => { onAbort = () => reject(failure('ABORT_ERR', 'Voice cancelled.')); if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); })
      ]);
      if (!Buffer.isBuffer(output) || output.length > maxOutputBytes) throw failure('VOICE_INVALID_AUDIO', 'Invalid voice output.');
      return output;
    } finally { clearTimeout(timer); if (onAbort) signal.removeEventListener('abort', onAbort); }
  }
  async drain() {
    if (this.current || this.closed || !this.queue.length) return;
    const job = this.queue.shift(), controller = new AbortController(); this.current = controller; let result = null;
    this.attempts++; this.lastAttemptAt = this.timestamp(); this.currentStage = 'speech';
    try {
      let wav;
      this.fallback = '';
      this.fallbackCode = null;
      if (this.piperSpeech) {
        this.model = 'Piper Joe';
        const piperController = new AbortController(), cancelPiper = () => piperController.abort();
        controller.signal.addEventListener('abort', cancelPiper, { once: true });
        try {
          const render = (_command, _args, options) => {
            const task = Promise.resolve().then(() => this.piperSpeech(job.text, options));
            this.pendingPiper.add(task);
            task.finally(() => this.pendingPiper.delete(task)).catch(() => {});
            return task;
          };
          // The Keeper can render on a single core while the band is playing.
          // A world brief needs more time than the short voice check.
          const timeout = this.piperTimeoutMs ?? Math.min(PIPER_MAX_TIMEOUT_MS,
            PIPER_SHORT_TIMEOUT_MS + Math.max(0, job.text.length - 100) * 250);
          wav = await this.stage('piper-joe', [], Buffer.alloc(0), MAX_WAV_BYTES, piperController.signal, render, timeout);
          validatePiperWav(wav);
        } catch (error) {
          if (this.closed || controller.signal.aborted) throw error;
          this.fallbackCode = error?.code === 'PIPER_UNAVAILABLE' ? 'PIPER_UNAVAILABLE'
            : error?.code === 'ETIMEDOUT' ? 'PIPER_TIMEOUT'
            : error?.code === 'VOICE_OUTPUT_LIMIT' ? 'PIPER_LIMIT'
            : 'PIPER_FAILED';
          this.fallback = PIPER_FALLBACK_MESSAGES[this.fallbackCode] + ' Using the basic offline voice.';
          wav = null;
        } finally {
          piperController.abort();
          controller.signal.removeEventListener('abort', cancelPiper);
        }
      }
      if (!wav) {
        this.model = 'eSpeak NG';
        wav = await this.stage('espeak-ng', SPEECH_ARGS, Buffer.from(job.text + '\n', 'utf8'), MAX_WAV_BYTES, controller.signal);
      }
      if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') throw failure('VOICE_INVALID_AUDIO', 'Invalid speech WAV.');
      this.currentStage = 'encoder';
      const pcm = await this.stage('ffmpeg', PCM_ARGS, wav, MAX_PCM_BYTES, controller.signal);
      if (!pcm.length || pcm.length % 4) throw failure('VOICE_INVALID_AUDIO', 'Invalid stereo speech PCM.');
      const samples = new Int16Array(pcm.length / 2);
      for (let index = 0; index < samples.length; index++) samples[index] = pcm.readInt16LE(index * 2);
      if (!this.closed) { result = { samples, sampleRate: JAZZ_VOICE_SAMPLE_RATE, channels: JAZZ_VOICE_CHANNELS }; this.available = true; this.error = ''; this.errorCode = null; this.lastSuccessAt = this.timestamp(); }
    } catch (error) {
      if (!this.closed) { const info = diagnostic(error, this.currentStage); this.available = false; this.error = info.message; this.errorCode = info.code; }
    } finally {
      controller.abort(); this.current = null; this.currentStage = null; job.resolve(result); this.drain();
    }
  }
  close() {
    this.closed = true; this.current?.abort(); for (const job of this.queue.splice(0)) job.resolve(null);
    if (!this.pendingPiper.size) return Promise.resolve();
    let timer;
    return Promise.race([
      Promise.allSettled([...this.pendingPiper]),
      new Promise(resolve => { timer = setTimeout(resolve, 3000); })
    ]).finally(() => clearTimeout(timer));
  }
}
