// SPDX-License-Identifier: GPL-3.0-only
import { randomBytes } from 'node:crypto';
import { prepareScryptBlock, scryptBlockHeader, scryptProofValue } from '../../keeper/dvc-scrypt-protocol.mjs';

export const NICEHASH_SCRYPT_DIFFICULTY = 50_000;
export const EXTRANONCE_BYTES = 4;
const stratumScryptDiffOne = 0xffffn << (208n + 16n);

export function scryptShareTarget(difficulty) {
  if (!Number.isSafeInteger(difficulty) || difficulty < 1) throw new Error('Share difficulty must be a positive integer.');
  return stratumScryptDiffOne / BigInt(difficulty);
}

export function buildStratumJob(template, address, network, now) {
  const work = prepareScryptBlock(template, address, network);
  const id = randomBytes(8).toString('hex');
  // DVC reserves 12 bytes in its coinbase. A fresh four-byte prefix leaves
  // the conventional four-byte pool and four-byte miner extranonces.
  const coinbase1 = Buffer.concat([work.coinbasePrefix, randomBytes(4)]);
  const previous = Buffer.from(work.header.subarray(4, 36)).swap32();
  const notify = [id, previous.toString('hex'), coinbase1.toString('hex'), work.coinbaseSuffix.toString('hex'),
    work.merkleBranches.map(branch => branch.toString('hex')),
    template.version.toString(16).padStart(8, '0'), template.bits, template.curtime.toString(16).padStart(8, '0')];
  return { id, work, notify, coinbase1, time: template.curtime, created: now, blockTarget: BigInt('0x' + work.target), shares: new Set() };
}

export function checkStratumProof(job, extraNonce1, extraNonce2, time, nonce) {
  const coinbase = Buffer.concat([job.coinbase1, extraNonce1, Buffer.from(extraNonce2, 'hex'), job.work.coinbaseSuffix]);
  const header = scryptBlockHeader(job.work, coinbase, time, nonce);
  return { coinbase, header, proof: scryptProofValue(header) };
}
