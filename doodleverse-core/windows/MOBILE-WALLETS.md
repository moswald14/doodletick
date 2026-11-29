# Doodleverse wallet formats for Android and iPhone

The Windows miner ZIP includes `Doodleverse-Paper-Wallet.html`. Extract it and open it in a browser offline to make or recover a main-network paper wallet. Its receiving QR contains the plain public address. Its private QR contains the plain spending key in compressed WIF. **Recover from paper → Save encrypted backup** turns that key into the same encrypted JSON that Keeper uses.

## Which file to import

| Input | What the app can do |
| --- | --- |
| A public address or receiving QR | Receive or mine to the address after validating it for the selected DVC network. |
| `doodleverse-mining-address-v1` JSON | Import the receiving address and network together. |
| `doodleverse-scrypt-wallet-v1` JSON | Read the public receiving address right away. Restore spending by unlocking the backup locally with its password. |
| A compressed WIF key or private QR | Recover spending in a private, offline flow. Check that the derived address matches the printed address if present. |

Windows Wallet Manager uses the address and network when it opens either JSON format. It exports the public-only format below. Use Keeper's native wallet to unlock or restore the encrypted backup. Keep the paper key, backup file and password private.

```json
{"format":"doodleverse-mining-address-v1","network":"main","address":"<public DVC address>"}
```

Export the three fields shown. The Windows importer also recognizes an optional numeric `version` of `1`.

## Network and key encoding

| Network | Genesis hash | P2PKH prefix | P2SH prefix | Compressed WIF prefix |
| --- | --- | --- | --- | --- |
| `main` | `0307d627595365a02cbcfd7c2614be41b1f38989ac550f5499343226f1d2d9bb` | `0x1f` | `0x32` | `0x9f` |
| `test` | `99e61f98fedac138dfb311d88779023b60aa9601f87d1c35d94e9a837f75ce05` | `0x41` | `0x7f` | `0xc1` |
| `regtest` | `e410039c6dc7111cf8b680962a2fc7fdafec5878f96dce4e79043d754417a44e` | `0x70` | `0x7b` | `0xf0` |

Addresses use Bitcoin-style Base58Check. Append the first four bytes of double SHA-256 to the payload, then encode with the case-sensitive alphabet `123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz`. Validate the checksum and expected network prefix on import. An address payload is one prefix byte followed by a 20-byte hash. The native wallet and paper maker create P2PKH addresses using RIPEMD-160 of SHA-256 of a 33-byte compressed secp256k1 public key. The miner also accepts the network's P2SH prefix for public payouts.

A paper spending key uses a 34-byte Base58Check payload. Concatenate the network's WIF prefix, the raw 32-byte big-endian secp256k1 private scalar and the compression byte `0x01`. The resulting WIF is 52 characters. Validate the checksum, prefix, compression byte and scalar before deriving its public key.

## Encrypted backup version 1

Parse one UTF-8 JSON object of up to 4,096 bytes. Require the listed keys and reject duplicate or extra keys. Use lowercase hex without a `0x` prefix for binary fields. `genesis` is the selected network's hash from the table. `publicKey` is the 33-byte compressed public key in hex. Derive and compare the public address before treating the backup as belonging to that wallet.

1. Derive a 32-byte AES key with PBKDF2-HMAC-SHA-256, 600,000 iterations and the 16-byte salt in `kdf.salt`. Use the exact UTF-8 password bytes without trimming or Unicode normalization. Keeper accepts at least 12 Unicode code points and at most 1,024 UTF-8 bytes. [PBKDF2 specification](https://datatracker.ietf.org/doc/html/rfc8018#section-5.2)
2. Reconstruct the AES-GCM additional authenticated data (AAD) from the fields below in exactly this order. Encode the compact JSON as UTF-8 without spaces, indentation or a trailing newline. Substitute values from the validated backup for the angle-bracket placeholders. The order and whitespace of the backup file itself may vary.

```json
{"format":"doodleverse-scrypt-wallet-v1","version":1,"network":"<network>","genesis":"<genesis>","address":"<address>","publicKey":"<publicKey>","kdf":{"name":"PBKDF2","hash":"SHA-256","iterations":600000,"salt":"<salt>"},"cipher":{"name":"AES-GCM","iv":"<iv>"}}
```

3. The full backup has the same fields plus `cipher.data`. It holds 48 bytes in hex, with 32 ciphertext bytes followed by the 16-byte authentication tag. Open it using AES-256-GCM, the reconstructed AAD and the 12-byte nonce decoded from `cipher.iv`. The verified plaintext is the raw 32-byte private scalar. Derive the compressed public key and receiving address from it and require both to match the backup. Generate a fresh random salt and nonce for each new backup. [Web Crypto AES-GCM](https://www.w3.org/TR/webcrypto-1/#aes-gcm-operations)

On Android, use `AES/GCM/NoPadding` with `GCMParameterSpec(128, iv)` and call `updateAAD` before decryption. On iPhone, build a CryptoKit sealed box from the nonce, ciphertext and tag separately, then pass the same AAD to `AES.GCM.open`. [Android Cipher](https://developer.android.com/reference/javax/crypto/Cipher), [Android GCM parameters](https://developer.android.com/reference/javax/crypto/spec/GCMParameterSpec), [Apple CryptoKit AES.GCM](https://developer.apple.com/documentation/cryptokit/aes/gcm)
