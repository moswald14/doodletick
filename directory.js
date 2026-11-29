const schema = 'doodleverse-node-directory-v1';
const genesis = '0307d627595365a02cbcfd7c2614be41b1f38989ac550f5499343226f1d2d9bb';
const explicitLoopback = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:[/?#]|$)/i;
// Register numeric endpoints in their canonical form so the same value works in Keeper options.
const peerEndpoint = /^((?:\d{1,3}\.){3}\d{1,3}|\[[a-f0-9:]+\]):([1-9]\d{0,4})$/;
const invalidUrlCharacters = /[\\\s\u0000-\u001f\u007f]/;
const blockHash = /^[a-f0-9]{64}$/;

function webAddress(value) {
  if (typeof value !== 'string' || value.length > 4096 || invalidUrlCharacters.test(value)) {
    throw new Error('Enter a valid Keeper web address.');
  }
  if (!/^https?:\/\/[^/]/i.test(value)) throw new Error('Start the address with https:// or a local http:// address.');
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a valid Keeper web address.'); }
  if (url.username || url.password) throw new Error('Enter only the web address. Sign in directly on the Keeper.');
  if (url.protocol === 'http:' && !explicitLoopback.test(value)) {
    throw new Error('Use HTTPS for a network Keeper, or HTTP with localhost, 127.0.0.1, or [::1].');
  }
  return url;
}

export function keeperMinerUrl(value) {
  const url = webAddress(typeof value === 'string' ? value.trim() : value);
  if (/^\/hassio\/ingress(?:\/|$)/.test(url.pathname)) {
    throw new Error('Open Mushroom Miner from the Keeper in Home Assistant.');
  }
  const ingress = url.pathname.match(/^(.*\/api\/hassio_ingress\/[^/]+)(?:\/|$)/);
  const base = ingress
    ? ingress[1]
    : url.pathname.replace(/\/[^/]+\.html?$/i, '').replace(/\/$/, '');
  url.pathname = base + '/scrypt.html';
  url.search = '';
  url.hash = '';
  return url.href;
}

function isPublicIp(host) {
  if (host.startsWith('[')) {
    const address = host.slice(1, -1);
    return /^[23][a-f0-9]{3}:/.test(address) && !/^(?:2001:(?:db8|2):|3fff:)/.test(address);
  }
  const [a, b, c] = host.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}

function isPublicPeer(value) {
  if (typeof value !== 'string') return false;
  const endpoint = value.match(peerEndpoint);
  if (!endpoint || Number(endpoint[2]) > 65535) return false;
  try {
    return new URL('http://' + value + '/').hostname === endpoint[1] && isPublicIp(endpoint[1]);
  } catch { return false; }
}

function readMiner(node) {
  if (!node || typeof node.label !== 'string' || !node.label.trim() || node.label.length > 80) {
    throw new Error('Invalid directory label.');
  }
  const url = webAddress(node.minerUrl);
  const host = url.hostname.replace(/\.$/, '');
  const numeric = host.startsWith('[') || /^\d+(?:\.\d+){3}$/.test(host);
  const hasPublicHost = numeric
    ? isPublicIp(host)
    : host.includes('.') && !/(?:^|\.)(?:local|localhost)$/.test(host);
  if (url.protocol !== 'https:' || !url.pathname.endsWith('/scrypt.html') || url.search || url.hash ||
      /\/api\/hassio_ingress\//.test(url.pathname) || !hasPublicHost) {
    throw new Error('Invalid public miner address.');
  }
  return { label: node.label.trim(), minerUrl: url.href };
}

function readBootstrap(value) {
  if (value == null) return null;
  if (value.href !== 'bootstrap.json' || !Number.isSafeInteger(value.height) || value.height < 1 ||
      typeof value.sha256 !== 'string' || !blockHash.test(value.sha256) ||
      typeof value.tip !== 'string' || !blockHash.test(value.tip)) {
    throw new Error('Invalid starter block information.');
  }
  return { href: value.href, height: value.height, sha256: value.sha256, tip: value.tip };
}

export function readDirectory(value) {
  if (value?.schema !== schema || value.network !== 'main' || value.genesis !== genesis ||
      !Array.isArray(value.peers) || value.peers.length > 32 || !value.peers.every(isPublicPeer) ||
      !Array.isArray(value.nodes) || value.nodes.length > 32) {
    throw new Error('Invalid Doodleverse node directory.');
  }
  return { peers: [...new Set(value.peers)], nodes: value.nodes.map(readMiner), bootstrap: readBootstrap(value.bootstrap) };
}
