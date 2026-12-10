## 0.19.21b — Paired file sharing and history checks

Keeper checks incoming encrypted file fragments against the accepted file and clears transfer receipts as peers disconnect. Reimporting already-known legacy DVC history skips a redundant replay. New or changed history still receives the full validation checks.

## 0.19.20b — Doodle Jazz Gold Label icon

Doodle Jazz uses the same Gold Label icon in its browser tab, home-screen bookmark, and player header.

## 0.19.19b — Feature a Jazz player

Give Piano, Bass, or Drums the star to hear extra musical detail from that player. The choice takes effect at a bar line and is saved with stations and links. **Even mix** returns to the regular arrangement.

## 0.19.17b — Doodle Jazz for the Pi

- The Jazz room shares the website player’s artwork and controls. Pick from twelve genres, set each player’s style, cue the tenor sax, or recall a named station.
- The Pi generates the music with the same instrument recordings as the website and can keep playing with the browser closed. Set a mood, schedule a rotation of saved stations or new mixes, and adjust this device’s listening volume separately.
- **I dig this!** saves what the band should play again. **Earlier recordings** holds the eight-chord recorder and replays saved passages.
- Chad uses the bundled Piper Joe voice and pauses the band for announcements after the speech is ready.

## 0.19.16b — Longer Piper Joe announcements

The band keeps playing while Piper Joe prepares longer world briefs on the Keeper. The voice status explains when the basic offline voice is needed.

## 0.19.15b — Piper Joe and Jazz moods

- Chad uses the bundled Piper Joe model on Home Assistant and signs off with “This is Chad with Doodle Jazz.” The band keeps playing while the announcement is prepared.
- Balanced, Sleepy, Focus and Uppy guide manual and hourly shuffles. A mood change starts with a mix in the current genre. Manual tempo stays available.
- The local audio stream keeps playing when online casting disconnects. Casting retries independently.

## 0.19.9b — Pi block relay and Windows hardware controls

Home Assistant Keeper can advertise and serve the public mainnet block history through the existing Coin Node discovery network. The Windows miner offers GPU, CPU, or both and displays live 3D and Compute activity in a floating window.

## 0.19.8b — Mainnet sync upkeep and wallet totals

Managed mainnet nodes periodically refresh the public peer directory and verify new starter blocks. Core keeps reconnecting to peers in the background. The Windows miner adds its own icon and refreshes the selected wallet’s confirmed balance from local Keeper.

## 0.19.6b — Windows desktop miner and saved receiving address

- Let the Windows GPU miner continue to the next job on the same device after a block is accepted.
- Open an encrypted native wallet backup or public mining address file in the Windows miner to fill its receiving address.
- Copy the public address or Windows CLI command from Mushroom Miner. Home Assistant users can save the public address with their own sign-in.

## 0.19.5b — Doodleverse account balances and mining

- Unlock the creator vault to view the tracked DVC total and each address’s spendable, immature and pending amounts. Other networks have watch-only address labels.
- Save a public mining reward address per local Keeper account and DVC network. Select among encrypted native wallets in the browser, with separate backups for each wallet.
- Check the connected node and its pending transactions in Mushroom Miner. The Windows command-line GPU miner uses the local Keeper for block work and can benchmark the GPU offline.
- Refresh the mainnet starter-block snapshot through height 16. Core validates the snapshot and connects to configured peers for continuing synchronization.

## 0.19.4b — Studio 2.10.1

- Export timed SRT captions from editable sung notes, with a choice of vocal track when available.
- Keep up to two minutes of recorded or imported audio in a project across eight clips. Individual imports can last up to 60 seconds.
- Make a local share file or open the public Dot Studio Gallery and Top 10 from Studio. Reuse the recorded 0.19.1b runtime images.

## 0.19.3b — Dot Studio Gallery

- Add Studio 2.10 to Keeper with an Export share file and a link to the public Dot Studio Gallery and Top 10.
- Render the short listening preview locally. Open the gallery to review and publish a share file.
- Keep existing Studio and Telephone projects editable. Reuse the recorded 0.19.1b runtime images for this application update.

## 0.19.2b — Studio 2.9 generators

- Add Doodle Jazz to editable Melody notes, Random beat and melody, a 24-hour Coin Wave, and an AI sketch handoff. Preserve existing Studio and Telephone projects without changing saved formats.
- Allow only the Studio document to contact api.exchange.coinbase.com and api.coingecko.com when its user requests market data. Keep CSV import available without network; AI uses copy/open/paste without a Keeper provider endpoint or stored credentials.
- Overlay the matching app source on verified immutable 0.19.1b images. Preserve native Core, coin/signature rules, data directories and the official checked-image release pipeline.

## 0.19.1b — Dot Wave Studio 2.8

- Update the existing embedded Studio with reviewed Hum to Melody and waveform capture, WOOFpad two-voice patches, recorded instruments and editable singing.
- Keep Telephone World source text and soundtrack editing, original bundled sounds, browser drafts, and the existing application identity.
- Preserve all Keeper storage, peer, payment, signing and native Core formats. The Home Assistant image reuses the pinned, checked 0.19b native runtime and overlays the matching application source.

## 0.19b — Telephone dating in Home Assistant

Open **Telephone Dating** in the Keeper sidebar. A dating account uses the same sign-in key, profile, matches and private conversations on the public dating site and in Keeper. The Home Assistant session opens Keeper, then a separate dating sign-in opens the dating account. See the [MozCorp guide](MOZCORP.md).

## 0.18b

Dotlands now saves online rooms on this Keeper. Each human pays **1 private garden Doodle Coin once per room**, including the creator. Returning with the same vault identity is free. Confirmed moves and seats survive all browsers closing and Keeper restarts. Friends use the same reachable Keeper and its existing access controls; there is no new public access route. Solo, pass & play and computer seats are free.

Rooms reserve a seat before payment and keep signed admission receipts. Interrupted requests recover without a second fee. The game frame never receives the vault key. Active games check every five seconds and idle when hidden or offline. Corrupt storage fails closed for saved rooms without replacing the data or blocking the vault. Back up the witness identity, garden ledger and room storage together while stopped. Earlier temporary browser-hosted rooms are not migrated.

Validation: 1,118 automated checks passed, including two-player payment, play and restart recovery through the Home Assistant gateway. Two-browser play verified maximum-army attrition, copy-code, continuing after the host closed and returning to an identical board after both browsers closed. The 390x844 browser layout was inspected; physical-device testing remains unverified. See [Dotlands](DOTLANDS.md) for recovery and limits.

## 0.17b — Doodleverse paper wallet

Select **Paper wallet maker** next to **Your mining patch**. The standalone HTML creates a main-network DVC address offline and prints the receiving address and private key with QR codes. It can also recover a printed key into an encrypted Keeper wallet backup. [Paper wallet guide](paper-wallet/README.md)

## 0.16b — Jazz band voices, rhythm and feedback

- Select speed, two through seven beats per bar, phrase length, drum groove and key. Suggested keys follow the genre and Beat only plays the percussion.
- Use the sounds you kept in Dot Wave or import an editable recipe. Assign it to piano, bass or drums. The next bar uses the new sound and the Keeper remembers it across restarts.
- Naming a song after a verified payment and keeping an eight-chord passage teach the band which progressions to revisit. Keeper can check model access without a new song or payment.
- Test voice reports whether the announcer generated audio. Home Assistant retries local synthesis through its installed audio tools when command lookup fails.
- Long measures fit the eight-chord recording limit. Existing signed feedback and audio can still be replayed.

## 0.15b — Telephone World paragraphs and AI proposal diagnostics

New Bullshit Telephone World stories display proper paragraph breaks in the machine and retain them when carried into Dot Studio. The private-room change updates the approved bundle fingerprint; private station source remains separately installed.

The upgrade desk now distinguishes provider authentication, permissions, recognized quota/rate limits, unavailable models, rejected requests and service failures using fixed local messages. Provider error text and credentials are never displayed or saved. Failed requests make no automatic retry and create no proposal; configuration alone does not establish working provider access.

Oversized or incomplete shared-service uploads receive a complete JSON rejection before closing. Cleanup discards at most 64 KiB for at most 250 ms without buffering it; request limits and rejection before storage writes remain enforced.

After the Keeper update, install the matching private MozCorp ZIP. Existing source text, master copies, saved endings, animal sessions and Studio scores remain exact. Typed literal backslashes in source or machine signals are preserved. Shared cloud, HOPE-LON and upgrade proposal formats, native coin rules and Home Assistant access remain unchanged.

## 0.14b — Home Assistant Jazz radio

Jazz now broadcasts from Home Assistant, with free VDO.Ninja listening, independent local output volume and mute, eight distinct jazz genres, structured shuffle and hourly player changes under an unlockable Never stop guard. A started station resumes after Keeper restarts; power, network and third-party outages can interrupt it.

Optional offline voice announces settings, the Doodle clock color and dated constructive headlines from NASA/UN plus Open-Meteo modeled world weather. I dig this! saves exactly four previous chords and four starting at the click, with original MP3 audio and an independently signed, hash-linked local Doodlechain receipt. The private library is included in cold app backups and does not evict old recordings. Chord receipt also downloads a signed current snapshot.

Paid PEPE/OpenAI naming remains off until the owner finishes separate API setup. Existing vault identities, garden/DVC formats, private MozCorp rooms, Shelf Defense and Telephone/Studio work are preserved. No new ports, capture permissions or administrative API access. See JAZZ.md for operation, dependencies and tested limits.

## 0.13b — Native Scrypt coin, wallet and Windows miner

Adds a separate Pepecoin-derived Doodleverse Core chain with Scrypt 1024/1/1 proof of work, a fixed 21,000,000 DVC maximum, a publicly disclosed 1,000,000 DVC founder allocation and 20,000,000 mineable DVC. The native founder address is recorded in the public signed enrollment record. The allocation belongs in the first mined block; importing that record does not issue funds. Coinbase rewards mature after 30 confirmations. Ethereum, PEPE, Pepecoin, legacy Keeper DVC and garden balances remain separate.

The new **Doodleverse Coin** page accepts a native receiving address without connecting or unlocking a wallet. Its red **MINE NOW** button, **Keep mining**, **Stop**, Eco/Balanced GPU intensity and GITTIT::GODDIT console run browser WebGPU Scrypt work against the connected Core node. Found blocks are verified before acceptance. Hiding the page stops GPU work; reopening never resumes it automatically. No CPU miner starts as a fallback.

**Your wallet · Receive & send** creates or restores a native wallet encrypted in this browser using AES-GCM and PBKDF2. Keys and passwords stay local. Download a separate encrypted wallet backup and retain its password; the creator vault and Home Assistant backup do not replace it. Payments authenticate previous transaction values locally, use exact amounts, show recipient/change/fee review, and sign only after explicit confirmation. The minimum payment is 0.01 DVC. Submission can remain pending and is not an assurance of final settlement.

The portable Windows GPU miner bundles Core, Keeper, Node.js, corresponding source and notices, with explicit Start/Stop launchers and persistent data outside the extracted package. The Home Assistant app bundles a wallet-disabled node, defaults to the main network, preserves existing Keeper data, and keeps RPC on loopback. Optional TCP 38474 peer mapping is off on the host by default. Operators must connect matching reachable peers; no public seed network is claimed.

Disposable native Core checks covered browser GPU block acceptance, two-way wallet transfers, encrypted-backup restoration, maturity, duplicate retry, double-spend rejection and chain reorganization/restart. A consensus-sized block containing a long unrelated script and over 10,000 coinbase outputs was indexed and its reward spent successfully. These are test results, not evidence of live issuance or a distributed launch. Source review is not an independent security audit. There is no guaranteed value, earnings or redemption. Live deployment and release receipts are separate from this change list.

Existing creator identities, signed legacy formats, garden ledgers, Telephone/Studio projects, Shelf Defense, MozCorp services and prior founder archives are preserved. Back up the same installed app before updating; export browser wallets and projects separately. See the [Home Assistant guide](../doodletick/DOCS.md), [Core source and rules](../doodleverse-core/README.md) and [Windows instructions](../doodleverse-core/windows/README.md).

## 0.12b — MozCorp shared services

MozCorp cloud savepoints, the fictional HOPE-LON feed and the upgrade proposal desk now run in this Keeper and persist with its app data. Savepoints support export/import, guarded restoration and explicit removal. The feed starts paused and accepts only fictional personas and solved game cases; personal desks remain separate.

Upgrade proposals can be written locally or explicitly requested from OpenAI after optional server-side configuration and instruction-only consent. Versions, review decisions and release references persist here; approval never executes or deploys code. Existing private-site data needs an explicit export/import. Telephone fixes retain the complete Animal Telephone workspace in projects, preserve exact held source, carry feed session guards correctly and restore cloud snapshots into a separate checked room. Existing Shelf Defense, Phrase lab, Credits 14, Blooper Reel 15, Studio scores and signed formats are retained.

## 0.11b — Shelf Defense

Adds Shelf Defense to Keeper: the original three-shelf tower-defense game, five defenders and skill trees, bosses, and the editable waveform attack lab. Same-tab navigation returns to Keeper or opens the idle edition. Browser battle saves retain their format and reopen paused.

Adds Idle shelves: one shared cookie bakery stored by Keeper, with five helpers, three shelves, upgrades, achievements and Story Stars. Mutations are serialized and protected against duplicate retries. Production continues while Keeper runs; stopped-server catch-up is capped at 24 hours without replaying backward clock intervals. Unread saves remain available for recovery.

Game counters are separate from DVC, garden balances and creator vaults. Home Assistant uses its existing ingress and app data backup, with no new ports, permissions or helper integrations. The installed private MozCorp bundle and existing identity formats are preserved.

## 0.10b

Adds an isolated private MozCorp station room and a pinned local bundle installer. The private source is installed separately; existing vault, garden, coin and identity formats remain unchanged.

Adds module 14 Credits and module 15 Blooper Reel. Credits name the fictional cast and active machine stages; the reel shows real pre-story takes from the current run. Both save as separate literal end cards, stay out of story feedback and skip held sources. Older saves reopen with the new controls reset and the hardwired exit preserved.

Adds Phrase lab: one-to-eight-word searches with repeats, saved checkpoints, a dictionary-backed candidate pile, Friendly mode, and a resumable queue that seals phrase batches using the unlocked Keeper. Work pauses when hidden or closed. Dictionary evidence is not a complete semantic test. Existing identities, drafts and signed formats are preserved.

Phrase posting now cancels if the vault session changes while preparing a batch. Telephone soundtrack generation also fits the last melody note into the song boundary, so affected text seeds generate, save and reopen normally without changing the writing.

## 0.9.3b — Telephone World, Studio and Jazz

Telephone World, Dot Wave Studio and Doodle Keeper share an explicit creative-project shelf. Keep source, protected master, story, character, poem, drawings and editable soundtrack together; review before copying into the encrypted vault or making a fictional map. Shared projects and portable exports are unencrypted and remain separate from vault keys and balances.

Doodle Jazz is included with smoother chord movement, call/repeat/answer phrases with rests, coordinated swing timing, and a straight bossa feel. All sound renders locally and waits for Play.

The release also fixes partial imports after invalid drawing data, edits made during slow saves or loads, and Stop during soundtrack preparation. Existing Keeper identities, signed formats and DVC rules are unchanged. Use a Home Assistant backup before updating and export browser projects separately. See VALIDATION.md for the tested scope and limitations.

## 0.9.1b

Telephone playback Stop now cancels pending project reads and rendering immediately. The integrated Studio includes all 49 recovered sounds. Local integration edition; live installation is coordinated separately.

## 0.9b — Telephone World and Dot Studio

Local integration source cut; publication, merging and live Home Assistant installation are separate actions. Verification results must be read from the integration report, not inferred from this change list.

- Add Bullshit Telephone World 2 and Dot Wave Studio 2.3 to the Keeper workspace, retaining the pending 0.8b Jazz room.
- Keep a shared browser project shelf for narrative input, protected master copy, story, character, poem, drawings and an attached editable Studio score. Save/reopen sessions and export/import portable `.telephone.json` copies.
- Add Studio's Telephone step: derive an editable score from a selected project, load an existing attached score, and save an edited score back. Use normal Studio playback and WAV/MIDI exports; Telephone can play the attached score through the same rendering worker. Playback remains opt-in.
- Stage a selected narrative as a vault draft only after unlocking and review. An occupied draft requires confirmation; normal sealing, signatures and witness requests remain separate.
- Create an editable playable map from a fictional project through the world workshop. Protected source modes remain protected; map export and sharing retain the workshop's credit and permission controls.
- Store the project shelf separately from the encrypted vault. Portable project exports are unencrypted. Exclude typing-drill entries, match profiles, corruptor passwords and volatile arcade minigame state from narrative snapshots.
- Serve same-origin scripts and rendering workers through desktop and authenticated ingress. News fetching starts only on an explicit news action; no remote executable news scripts are permitted.
- Preserve identities, signed record formats, garden accounting, mining and native-chain rules. See [TELEPHONE-WORLD.md](TELEPHONE-WORLD.md).

## 0.8b — Doodle Jazz room

Source checks and browser observations are recorded in [VALIDATION.md](VALIDATION.md). Installation and release receipts are separate from this source-cut report.

- Add **Jazz room** to the Keeper sidebar, opening the Doodle Jazz player in the same tab. **Back to Keeper** leaves the jazz page and stops its audio.
- Generate original piano, plucked upright bass and percussion locally, with **Velvet swing**, **Blue hour** and **Bossa garden** styles. The trio keeps composing new phrases without a programmed final song.
- Start only on **Play jazz**. Provide Pause/Resume, Stop, New set, master and instrument levels, mute, tempo, swing, room reverb and dim mode. Save sound preferences locally outside the vault; opening the page never resumes playback automatically.
- Continue background listening while the jazz page remains open and the device stays awake. Page exit, device sleep, browser suspension or an audio interruption can end playback. The Keeper server itself does not play audio through Home Assistant hardware.
- Serve the player and worklet as external same-origin assets under the existing Keeper and authenticated-ingress policy. Listening needs no vault, wallet connection, microphone or streaming account.
- Preserve creator identities, signed formats, garden accounting and native-chain rules. See [JAZZ.md](JAZZ.md) for controls and boundaries, and [VALIDATION.md](VALIDATION.md) for checked behavior.

## 0.7b — Sleep garden and Keeper time

0.7b is published. See the validation report for checked behavior and deployment limits.

- Add a Sleep garden with locally generated soft wind, combined Dot Wave mushroom voices, reduced static and adjustable arcade blips/pops. Listening-only starters work without a vault; saved garden recipes and local recipe files can be loaded explicitly.
- Start only on **Start sleep sounds**. Default to eight hours at 15% volume and schedule a final-minute fade and stop against the audio clock. Stop, mix/source changes, page exit and browser audio interruptions require a new Start.
- Allow intentional background listening. Vault autolock clears owned recipes for next play while already-rendered sound can finish without keys; it cancels an owned mix still preparing. Keep the page open and the computer awake.
- Add fresh nonce-bound Keeper time signatures, bounded round trips, uncertainty/stale status and elapsed-time clock projection. Small corrections adjust gradually; confirmed large corrections reanchor the display and may move it backward without replaying rewards. Automatic day/night appearance uses projected Keeper time with the existing time zone and chosen hours. Private garden requests require fresh time from their Keeper; no Internet UTC or distributed-consensus accuracy is claimed.
- Preserve creator identities, signed formats, private garden rewards, native DVC supply/consensus and existing saved data. Listening does not plant, harvest or mine.
- See [TIME-AND-SLEEP.md](TIME-AND-SLEEP.md) for the controls and [VALIDATION.md](VALIDATION.md) for verification status.

## 0.6.2b — Mine to a reward address

- Add an editable Mining reward address with full nonzero `0x` address validation and mixed-case checksum checks. MINE NOW works without connecting a wallet or opening a wallet prompt.
- Show the mining destination's available funds, immature rewards and pending outgoing payments separately from the wallet used for sending. Nightcap and its session counter follow the mining address.
- Add optional Use connected wallet address. Connecting fills only an empty mining field; changing the reward address cancels unfinished work and repeat mode.
- Make console status and balance identify the mining destination. No new address command is added. Signed sending still requires the controlling wallet's approval.
- Keep supply, consensus, identities, v1/v2 records and saved chain data unchanged; no migration is required.
- See [VALIDATION.md](VALIDATION.md) for address-only mining, spending isolation, browser checks and deployment limits.

## 0.6.1b — Nightcap and GITTIT::GODDIT

- Added command input with labeled output and errors to the native Coin page.
- Added help, status, balance, refresh, wallet discovery/connection, algorithm,
  intensity, repeat, mine, stop and clear commands using existing app controls.
- Added the Nightcap mushroom preset, opt-in Keep mining and an auto catcher
  that counts exact accepted blocks and refreshes immature rewards.
- Repeat mode stays in the foreground, starts only on MINE NOW or mine, and
  resets on Stop, off, hide, account changes or errors.
- Recorded sampled mining progress and known GPU recovery guidance, with bounded
  in-memory output, safe text rendering and no command replay after cancellation.
- Kept the native genesis, supply, signatures, saved identities and transfer
  review unchanged. This update does not start mining automatically.

## 0.6b — Native DVC mining and payments

- Add an independent native Doodleverse chain with a fixed 21-million cap: one million disclosed founder coins and 20 million mineable coins. The original founder certificates and existing garden balances are preserved separately.
- Add the red **MINE NOW** button, real SHA-256/SHA-256d GPU algorithms, three intensity settings, Stop and bounded work. Native rewards mature after six further blocks.
- Add wallet-controlled native signatures, exact payment review, sending, receiving, payment requests and account history. No Ethereum transaction or token allowance is used by native DVC.
- Persist and independently replay the chain; validate supply, proof, signatures, nonces, funds and competing-chain work. Add bounded manual peer sync over authenticated, encrypted browser pairing.
- Keep Home Assistant ingress authentication and loopback-only Keeper access. No new public ports, VPN, seed or relay is installed. Each connected node independently validates the public history.
- Early network limits: direct reachability and open browser Coin pages are required for pairing; no exchange, bridge, cash value or mature network security is claimed. See [native rules](NATIVE-DVC.md) and [validation](VALIDATION.md).

## 0.5.1b — Optional Ethereum read compatibility

This update is in preparation; publication and installation are pending.

- Add explicit PublicNode Ethereum chain-1 reads for wallets whose account connection works but exact-block queries fail. The selected wallet still handles account/network checks and purpose-specific message signing.
- Keep wallet reads as the default. Do not save the service choice, call it on load, switch networks or fall back automatically. Disclose the connecting IP, public-address/block queries and ERC-1271 public digest/signature sent to the read operator.
- Preserve EIP-1898 block-hash/canonicality checks and reject unsupported chains or unavailable state. Safe method/numeric-code diagnostics replace opaque failures without displaying raw provider payloads.
- Preserve creator vaults, Keeper data and existing v1/v2 proof formats. This flow requests no payment, allowance, transaction, delegation or deployment; DVC remains non-spendable.
- Validation: all 287 combined app checks passed, including 44 wallet/UI and 17 mock-transport checks. Repository checks verified 241 public files and 68 matching generated runtime files. Chrome verified safe method/code diagnostics with no fallback, explicit PublicNode selection, live exact-block reads, disposable creator/mock-wallet signatures, real difficulty-16 GPU work, independent public-record verification and reload without automatic wallet activity. A separate public-address Node read probe passed with TLS verification enabled. Publication and deployment are pending; a complete live Coinbase Wallet recipient proof remains unresolved.

Earlier entries retain their source-cut wording. The published 0.5b Home Assistant update was subsequently verified with the same witness, zero receipts and automatic-update setting preserved; see [VALIDATION.md](VALIDATION.md).

## 0.5b — Weather and background music

- Add the expandable Weather & music panel below the top bar, across app views.
- Add manual city search, saved/clearable location, C/F and a three-day Open-Meteo forecast. No automatic geolocation; attribution and free-API usage terms stay visible.
- Add original local Phone cord, Mushroom grove and Afterglow soundscapes with Play/Pause, Mute and volume. No autoplay; hiding pauses playback and page exit releases audio resources.
- Preserve creator identities, signed proof formats and garden accounting.
- Validation: 263 combined checks passed, including 14 weather and 11 music checks. Chrome verified live sample-city weather, saved/cleared state, music controls/preferences, app-view continuity and narrow/red-night layouts. Audible output, actual Coinbase signing and the Home Assistant 0.5b update remain unverified; see VALIDATION.md.

## 0.4b — Wallet-bound founder recipient

- Added a separate v2 recipient record that preserves the complete v1 founder proof and requires its original creator key plus the chosen wallet to sign. Fresh bounded GPU work commits both signatures.
- Added explicit injected-wallet discovery, account selection, recipient review and message signing. No payment, approval, network switch, delegation or deployment method is available in this flow.
- Ordinary wallet signatures verify offline; deployed ERC-1271 wallets need read-only verification against their declared chain and block. Unsupported wallet variants fail without granting a verified status.
- Preserved browser vaults, garden balances, Keeper state and v1 certificates. DVC remains prelaunch with zero spendable coins and no adopted issuance mechanism.
- Validation: 238 combined app checks and 10 offline EVM tests passed; the signature bundle reproduces. Chrome verified the full disposable-wallet flow with real WebGPU, public copy, reload and import. Actual Coinbase and live 0.4b installation remain deployment checks.

## 0.3b — Doodleverse direction, direct peers and GPU founder proof

- Removed the Tailscale runtime, peer HTTP bridge and Home Assistant tunnel/network privileges. Native WebRTC now carries signed game/file pairings with two-sided spirograph confirmation. No outside relay is configured; direct reachability remains network-dependent.
- Kept local garden/directory access and existing signed identities/ledgers. Room codes require the same Keeper. Old transient pairing codes must be recreated; remote garden data has not moved. Legacy VPN backup files remain inert for rollback.
- Added a separate Doodleverse Coin page for a disclosed, signed 1,000,000 DVC founder-allocation certificate, independent proof verification and bounded opt-in WebGPU work. It creates no spendable DVC balance or adopted genesis. Future network supply is unadopted.
- Added the public Doodleverse direction and invitation to human contributors, including communication, the proposed foundation and eventual food-day organizing goals.
- Validation: 182 combined app checks passed. Actual Chrome GPU proof, Stop and public proof copy/import checks passed; actual native signed peers delivered messages and a 65,537-byte licensed file on one computer. Physical multi-device/NAT and a live DVC chain remain untested/unimplemented respectively.

# Doodle Tick releases

## 0.2b

- Adds per-player private and public wallet garden modes with separate balances.
- Private mushroom hours can be minted from the site. Optional proof mining uses signed expiring challenges, ownership checks, persistent hourly limits and idempotent claims. Start/Stop controls never begin mining automatically.
- Public mode connects an existing wallet, deploys or verifies a compatible ERC20 garden, reserves/registers recipe fingerprints, claims earned tokens, mines proofs and transfers whole tokens. Every transaction needs the player's wallet confirmation. Public tokens are separate for each chain and garden; there is no private-coin bridge or promised value.
- Home Assistant reports browser HTTPS capability separately from private-network enrollment. Ingress authentication and signature requirements remain enforced.
- Supports verified offline migration into an empty repository installation, with no-overwrite checks, restart protection and an intact old installation for rollback. App backups now stop the app for a consistent snapshot.
- Includes the Solidity contract, exact compiler input, OpenZeppelin notice and reproducible verification tools with source packages.

Visible release labels use `0.2b`; Node metadata uses `0.2.0-beta.0`. Existing signed data formats and saved identities remain compatible. See the release validation record for actual deployment and test evidence; local EVM tests do not establish public-network transaction behavior.

## 0.1b

The initial public baseline uses the maintainer-designated number **0.1b**. It includes the exhaustive hourly RGB clock, private arcade and file sharing, creator vault, Dot Wave mushroom recipes, hourly Doodle Coins, player transfers, decorations and mushroom trades. Earlier internal development numbers are not the public release sequence.

Home Assistant's HTTP view supports decorative recipe previews and explains that planting and trading need HTTPS. No cryptographic check is bypassed. The standalone localhost app retains its normal signed operations.

Public labels and status endpoints use `0.1b`; Node package metadata uses `0.1.0-beta.0` with `release: 0.1b`. Saved identities, proofs, recipes and ledgers retain their existing data-format versions. See [VALIDATION.md](VALIDATION.md) for baseline evidence and limits; fresh publication checks are recorded separately.

Future releases must update visible labels, status endpoints, cache names, package metadata, installers and release notes together. Do not rewrite an already published release asset or change a signed data-format version merely to rename an app release.
