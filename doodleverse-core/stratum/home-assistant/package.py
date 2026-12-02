#!/usr/bin/env python3
"""Build the self-contained Home Assistant local app directory and tarball."""

import argparse
import gzip
import hashlib
import json
from pathlib import Path
import re
import tarfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='new directory for the build')
    output = parser.parse_args().output.resolve()
    source = Path(__file__).resolve().parent
    repo = source.parents[2]
    config = (source / 'config.json').read_bytes()
    metadata = json.loads(config)

    keeper_dockerfile = (repo / 'doodletick/Dockerfile').read_text(encoding='utf-8')
    base = re.search(r'^FROM (ghcr\.io/moswald14/doodletick-aarch64@sha256:[a-f0-9]{64}) AS keeper-aarch64$', keeper_dockerfile, re.M)
    if not base:
        raise SystemExit('The Keeper Dockerfile needs a pinned arm64 Core image.')
    dockerfile = (source / 'Dockerfile.in').read_text(encoding='utf-8')
    dockerfile = dockerfile.replace('@CORE_IMAGE@', base[1]).replace('@VERSION@', metadata['version'])
    files = {
        'config.json': config,
        'Dockerfile': dockerfile.encode(),
        'README.md': (source / 'README.md').read_bytes(),
        'runtime/addon.mjs': (source / 'addon.mjs').read_bytes(),
        'LICENSE': (repo / 'LICENSE').read_bytes(),
    }
    for relative in [
        'doodleverse-core/stratum/pool.mjs', 'doodleverse-core/stratum/work.mjs',
        'doodletick/core-process.mjs', 'doodletick/core-network-directory.mjs',
        'keeper/dvc-scrypt-node.mjs', 'keeper/dvc-scrypt-protocol.mjs',
    ]:
        files['runtime/' + relative] = (repo / relative).read_bytes()
    files['runtime/doodletick/core-source/chain-manifest.json'] = (repo / 'doodleverse-core/chain-manifest.json').read_bytes()

    output.mkdir(parents=True, exist_ok=False)
    app = output / metadata['slug']
    for relative, content in files.items():
        target = app / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)

    archive = output / (app.name + '-' + metadata['version'] + '.tar.gz')
    with archive.open('xb') as raw, gzip.GzipFile(fileobj=raw, mode='wb', filename='', mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode='w') as tar:
            for relative in sorted(files):
                target = app / relative
                info = tarfile.TarInfo(f'{app.name}/{relative}')
                info.size = target.stat().st_size
                with target.open('rb') as data:
                    tar.addfile(info, data)
    print(str(app))
    print(str(archive))
    print('SHA256 ' + hashlib.sha256(archive.read_bytes()).hexdigest())


if __name__ == '__main__':
    main()
