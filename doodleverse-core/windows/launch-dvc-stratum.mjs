// SPDX-License-Identifier: GPL-3.0-only
import { parseScryptCliArgs, parseStratumEndpoint } from './mine-scrypt-cli.mjs';

// The first Windows launcher grants only the ability to run its own bundled
// runtime. Validate the destination before passing its exact network scope.
const interrupt = () => {};
try {
  const options = parseScryptCliArgs(Deno.args);
  const { host, port } = parseStratumEndpoint(options.stratum);
  const args = [
    'run', '--unstable-webgpu', '--no-config', '--no-lock', '--no-prompt', '--cached-only',
    `--allow-net=127.0.0.1,${host}:${port}`, '--allow-env=DVC_STRATUM_PASSWORD',
  ];
  if (options.engine !== 'gpu') args.push('--allow-read=./doodleverse-core/windows/scrypt-cpu-worker.mjs');
  if (options.gpuDevices) args.push('--allow-run=./Doodleverse-Gpu.exe');
  const child = new Deno.Command('./runtime/deno.exe', {
    args: [...args, 'doodleverse-core/windows/mine-scrypt-cli.mjs', ...Deno.args],
    stdin: 'inherit', stdout: 'inherit', stderr: 'inherit',
  }).spawn();
  // Both processes share the console. Let the miner receive Ctrl+C and finish
  // tracking the status of any block it already sent before this wrapper exits.
  Deno.addSignalListener('SIGINT', interrupt);
  try { Deno.exitCode = (await child.status).code; }
  finally { Deno.removeSignalListener('SIGINT', interrupt); }
} catch (error) {
  console.error(error.message);
  Deno.exitCode = 1;
}
