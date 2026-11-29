import { keeperMinerUrl, readDirectory } from './directory.js';

const form = document.getElementById('connect-form');
const address = document.getElementById('keeper-url');
const error = document.getElementById('connect-error');

form.addEventListener('submit', (event) => {
  event.preventDefault();
  let destination;
  try { destination = keeperMinerUrl(address.value); } catch (problem) {
    error.textContent = problem.message;
    error.hidden = false;
    address.setAttribute('aria-invalid', 'true');
    address.focus();
    return;
  }
  window.location.assign(destination);
});
address.addEventListener('input', () => {
  error.hidden = true;
  address.removeAttribute('aria-invalid');
});
document.getElementById('open-miner').disabled = false;

function appendItems(list, values, content) {
  for (const value of values) {
    const item = document.createElement('li');
    item.append(content(value));
    list.append(item);
  }
}

async function showDirectory() {
  const status = document.getElementById('directory-status');
  try {
    const response = await fetch('./network.json', { cache: 'no-cache', credentials: 'omit', redirect: 'error' });
    if (!response.ok) throw new Error('Directory request failed.');
    const { nodes, peers, bootstrap } = readDirectory(await response.json());
    if (bootstrap) {
      document.getElementById('starter-title').textContent = 'Starter blocks through block ' + bootstrap.height;
      document.getElementById('starter-blocks').hidden = false;
    }
    if (!nodes.length && !peers.length) {
      status.textContent = 'No public full nodes are listed yet. Open your Keeper with the address above.';
      return;
    }
    appendItems(document.getElementById('miners'), nodes, ({ label, minerUrl }) => {
      const link = document.createElement('a');
      link.href = minerUrl;
      link.textContent = label;
      return link;
    });
    appendItems(document.getElementById('peers'), peers, (peer) => {
      const code = document.createElement('code');
      code.textContent = peer;
      return code;
    });
    document.getElementById('listed-miners').hidden = !nodes.length;
    document.getElementById('listed-peers').hidden = !peers.length;
    status.hidden = true;
  } catch {
    status.textContent = 'The directory is unavailable. You can still open a Keeper you know.';
  }
}

showDirectory();
