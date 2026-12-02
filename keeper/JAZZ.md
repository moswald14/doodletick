# Doodle Jazz radio

Doodle Jazz continuously arranges an original band. In Home Assistant, the Keeper renders and broadcasts the music itself. Chrome can close and the PC can turn off while Home Assistant keeps playing.

## Open and listen

Open **Jazz room** in Keeper's sidebar. The room uses the shared Doodle Jazz layout, with genre artwork, the live player above **Controls**, and **Earlier recordings** below. Press **Play jazz** to start the Pi station and listen. If it is already running, **Listen here** joins it. **Pause listening**, output volume and **Mute** affect only this browser. Returning to Keeper or closing the page releases local listening and leaves the station running.

**Stop** ends the broadcast for everyone. **Listen forever** locks Stop; turn it off before an intentional stop. **Auto-shuffle** separately controls when the music changes. The Keeper remembers a started station and resumes it after restarting. Power, network, resource and casting-service outages can still interrupt delivery; this is not an uptime guarantee or a restriction on the Home Assistant administrator.

The output slider reaches 110%. It changes this device's listening level, while the piano, bass, drums and room controls change the shared band. **Dark mode**, local output and local mute stay in this browser. No microphone, camera, display capture, streaming account, creator vault or wallet is needed. Opening the page does not start a fresh station or play browser audio without a gesture. A running station remains running when the page opens.

The [classic Jazz page](public/jazz.html), served at `/jazz.html` on Keeper, remains available for Dot Wave player voices, casting, paid naming and signed receipt exports. Both pages control the same Pi station and use the same recording library.

## Twelve genres and the band

| Tab | Arrangement |
| --- | --- |
| Swing | Walking bass, swinging ride and changing 32-bar song form. |
| Blues | Relaxed twelve-bar dominant blues and turnarounds. |
| Bossa | Minor-key two-feel bass and interlocking straight rhythms. |
| Bebop | Quicker ii-V turns, secondary dominants and chromatic neighbors. |
| Cool | Soft brushes, spaced comping and restrained phrases. |
| Modal | Long Dorian vamps, open space and pedal/two-feel bass. |
| Latin | Afro-Cuban-inspired 2-3 son clave, anticipated bass and montuno-style comping. |
| Jazz funk | Minor/dominant vamps, sixteenth syncopation and a backbeat. |
| Polka | Accordion reeds, alternating bass notes and offbeat chords in two. |
| Jazz waltz | A bass downbeat, soft brushwork and a melody in three. |
| Second line | Parade snare figures, syncopated bass drum and blues turnarounds. |
| Jazz manouche | Short four-to-the-bar chords, root-fifth bass and a minor-key melody. |

Choose a **Genre** preset to set the piano, bass and drums together. Each player also has its own genre, level and mute control. An independent player genre makes a **Custom** mix over the preset's chord chart. The players share key, tempo and beats per bar. Polka starts in two beats and jazz waltz in three; you can choose another measure afterward. Bossa, Latin, funk and polka keep a straight pulse.

Select the star beside one player to give that player more musical detail while the other two support. Choose **Even mix** to clear it. The choice follows the station and its share link.

**Tenor sax** and **Scat singer** add guest players. **Cue sax solo** requests the next available sax feature. The piano and bass **Solo** switches and **Drum solos** control which players can take a turn. Features last four bars, with one soloist at a time; the live player identifies the current feature. **Beat only** keeps the drums and temporarily silences pitched players, including the guests, without discarding their settings.

Genre artwork and the generated stage title follow the audible arrangement. With a Custom mix, they follow the first player that differs from the preset, in piano, bass, drums order. Recorded instrument samples and synthesized alternatives play original arrangements; they are not recordings of existing songs or claims to reproduce a specific musician.

Arrangements take effect at the next bar. Instrument controls change the outgoing mix; local output does not. Room is a bounded server stereo effect. Station settings are shared by everyone authorized to open this Home Assistant app; browser volume and dim-room preferences stay local.

## Shuffle, mood and timing

**Shuffle the trio** changes one or two compatible instrument genres. **Undo** restores the preceding mix. **Auto-shuffle** offers Off, 5, 15, 30 or 60 minutes. Choose random mixes, saved stations, or both. Choosing either saved option copies your 20 most recent named stations to the Pi so it can rotate with your browser closed. After saving more stations, use **Update saved rotation** to refresh that list. The timer skips stations outside the selected mood's tempo range.

**Mood** guides random mixes. **Sleepy** uses 55–82 BPM with softer drums and more room. **Focus** uses 84–112 BPM and makes smaller changes between grooves. **Uppy** uses 118–156 BPM with a stronger beat and less room. **Balanced** allows the full tempo range. Choosing a mood changes the feel while keeping the current seed, players, key and measure. You can still adjust tempo directly, and opening a saved station recalls its saved musical settings.

**Vary key** lets a random mix move to a neighboring key. **Vary beats per bar** lets it choose a measure suited to the genre. Leave these off to keep your key and measure through shuffles.

**Tempo** sets 55–180 beats per minute. In **Key & timing**, the circle of fifths chooses a root; **Auto key** lets the band choose. **Suggest a key** proposes a neighboring key without an account or API request. Each genre retains its major, minor or modal character. The center controls choose two through seven **Beats per bar** and a **Phrase length** of Default, 4, 8, 16 or 32 bars. The moving dots follow the playing measure.

Outside text fields, selectors, links and buttons, **Space** toggles local listening, **M** toggles local mute and **N** selects Next. Editing controls retain their normal keyboard behavior.

## Save and share stations

**Save station** keeps a named mix in this browser. Leave its name blank to use the current stage title. Choose it from the list and press **Open station** to apply it to the Pi band. **Previous** and **Next** move through saved stations. With no other saved station, **Next** starts a new set, and **Previous** can return to an earlier set from this page session.

Named stations belong to this browser and Keeper address; they are separate from the Pi's active station and permanent recordings. Other listeners hear musical changes you apply, but do not gain your browser's station list. Keep copies of important station links before clearing browser data.

Under **Share**, **Copy settings link** makes a short public Doodle Jazz link for the controls. **Copy station link** also carries the opening seed, station name and up to 32 favorite progressions with their play weights. These links open the public Doodle Jazz player. To load one into the Pi, use **Share → Open station link**, paste the link, and choose **Apply mix**.

## Progressions you like

In the shared room, **I dig this!** remembers the recent chord progression on the Keeper. It does not start an audio recording. A completed **Name this song** result and a successfully saved eight-chord recording also reinforce their relevant progressions once. Payment retries, pending captures and repeated requests for an already saved recording do not add repeated likes. The band can revisit matching progressions in the same genre, with more-liked progressions receiving more weight while fresh variations remain possible. A manual key transposes a recalled progression into that key.

Turn **Recall liked progressions** off to stop favoring stored progressions in future choices. This leaves the saved preference memory intact. The displayed count reports stored musical preferences; this is local weighted selection, not training an external AI model. Playback, voice and keepsake recording need no OpenAI account.

Preference memory lives in the Keeper's separate `jazz-learning/memory.json`, with room for 128 progressions and 7,000 distinct positive responses. It does not change old signed recordings, payment receipts, balances or identities. If memory cannot update, a successfully saved passage remains saved and the radio continues. Include this file in the Keeper app backup.

## Give the players Dot Wave voices

Open the classic Jazz page at `/jazz.html` for these controls. Assignments are saved on the Keeper and are heard in the shared room too.

1. In **Dot Wave → Sound**, keep a named sound in **Your Sound Box**.
2. Return to Jazz at the same Keeper address and press **Use saved Dot Wave sounds**. This reads that browser's saved Sound Box only when you press it. If the sounds live at another address or on another device, use **Export** in the Sound Box and then **Import sound file** in Jazz.
3. Choose a named sound and **Piano**, **Bass** or **Drums**, then press **Give voice to player**.
4. Wait for **Voice saved**. The Keeper prepares and saves the voice before it joins at the next bar. Loading or selecting a file alone never changes the band or starts playback.

To restore a player, choose **Original trio voice** and press **Give voice to player** again. Each of the three players can have one saved assignment. All listeners hear the assigned instrument, including when the PC is off and Home Assistant continues broadcasting.

Imports accept a Dot Wave sound-library JSON file with up to 32 choices, an exported Studio patch or a mushroom recipe. The file limit is 512 KB; each selected editable voice must fit within 32 KB. Recordings, WAV files, remote audio URLs and scripts are not supported. Invalid imports leave the current assignments unchanged.

The saved voice retains its name, supplied creator/license/source credits, effects and editable recipe. Mushroom settings keep their seed. Studio patches use the same frozen waveform snapshot as **Keep sound**, including amp character and inversion; the original patch remains editable. Independent-pitch collisions become that snapshot when played as a pitched instrument. Listening Master and EQ are retained in a patch recipe but do not set the broadcast's listening volume.

**Export player voice** downloads the complete editable voice and its credits. A voice exported this way can be imported back into Jazz. Its contained recipe is a one-sound Studio library, Studio patch or mushroom recipe that can be reopened in the corresponding Dot Wave tool. Keep the complete Jazz file to retain credit fields that older Studio library imports do not display. Your chosen content license remains separate from the app's code license.

Voice preparation runs separately from the live audio clock. The Keeper saves recipes rather than imported executable code or arbitrary audio files, and recreates a bounded sample bank after restart. New keepsake recordings include the assigned musical voices; previously saved audio remains unchanged.

## Free casting

On the classic Jazz page, the **Let others listen** panel provides a VDO.Ninja listener link. Anyone with the link can hear the current broadcast, including its voice updates. Keep it private if you want a private audience. This listener invitation is separate from the public musical settings and station links. It is retained after normal restarts. Stopping ends delivery; starting the same station makes that invitation usable again.

**Listen here** plays from the Keeper over your home network. Local audio keeps going when the online casting connection is unavailable. Casting retries while Jazz plays.

Home Assistant supplies its own 48 kHz stereo PCM to native WebRTC. Opus targets 128 kbps; actual channels and bandwidth depend on negotiation and network conditions. Each listener needs a peer connection and bandwidth. The panel distinguishes advertisement from observed outgoing audio counters; a signaling connection alone does not establish audio delivery.

VDO.Ninja's fixed public signaling and TURN-discovery services are contacted when broadcasting starts. Direct WebRTC can disclose network addresses to peers; a relay can carry encrypted traffic when needed. The integration sends original music and enabled announcer speech. It does not send the Keeper URL, vault, private rooms, keys, saved chord library or API account. Home Assistant remains behind its authenticated ingress, with no new host ports, devices or administrative API permissions.

## Chad, news and weather

Switch **Announcer** on to hear Chad over the shared broadcast. Under **Voice settings**, set the voice volume or personal sign-off and choose whether to include **Chad's one-liners**. The default sign-off is “This is Chad with Doodle Jazz.” These settings affect all listeners; local output and mute still affect only this browser.

Home Assistant builds include the offline Piper Joe model. The Keeper prepares the complete speech clip while the music plays, then pauses the band's musical clock for the announcement and resumes afterward. Speech is excluded from keepsake recordings. If Piper cannot prepare the clip, the local eSpeak NG voice can take over; status identifies the fallback. Offline speech does not require a connected API account.

In **News**, **Read on air** enables a world brief about every two hours. The Pi reads the same published bulletin as the Doodle Jazz website and adds modeled weather from Open-Meteo. NASA and UN News supply headlines when the website bulletin is unavailable. **Read latest** requests a brief on demand and the panel shows its text and sources.

Chad's tip reminder plays about every 15 minutes of music by default. Use **Preview break** to hear it now or switch off **Play sponsor & tip breaks** to skip it.

With the broadcast running and Announcer switched on, **Preview voice** queues a short test. Listen through **Listen here** or a connected cast listener. A successful synthesis status means a clip was prepared; listening verifies delivery. The classic page retains **Test voice** and **Latest world update & sources** for the same station.

## Earlier recordings and signed keepsakes

Existing recordings remain on the Keeper and keep their original audio, hashes and signatures. Open **Earlier recordings** in the shared room to replay them, and use **Load older recordings** to see more. New musical settings, player voices and guest players do not remake earlier audio. Opening the drawer never starts a recording or plays audio automatically.

To save audio, let four chords play, open **Earlier recordings**, and press **Record eight chords**. This uses the original signed recording workflow: four completed chords before the click and four starting with the chord being played at that moment. It waits for the following chords to finish, then saves their original music as MP3 with a permanent signed receipt. Voice announcements are excluded. The exact captured audio can be replayed after the style changes or Keeper restarts.

The classic page's **I dig this!** button still performs this same eight-chord recording action. Its **Chord receipt** button separately downloads a Keeper-signed snapshot of the current music and clock color; a snapshot contains no replay audio. The shared room's top **I dig this!** button only remembers a progression, as described above.

Passage length follows the measure, speed and chord changes. At the slowest seven-beat setting, eight chords can last about 61 seconds. Recording processing has a 64-second limit; this is a bound, not a fixed passage length.

For audio downloads and signed receipt JSON, open the classic page's **Saved passages · listen again**. Older entries remain available through **Load older passages**. Receipts include all eight chord events, timing, arrangement, seed, clock color, audio SHA-256, previous receipt hash and the existing Keeper witness's public signature. The classic page verifies each displayed signature. The recording journal is separate from existing witness receipts, encrypted vaults, garden balances and DVC. It is your own Doodlekeeper's Doodlechain, not a public cryptocurrency transaction.

The private library is included in Home Assistant's cold app backups. It never silently removes old recordings. Its limit is 2,000 passages or 256 MiB of audio; two captures may be pending at once. A stop during an unfinished capture reports that it was interrupted. A record is permanent only after **Eight chords saved** is shown. Unread or damaged journal/audio files block new saves and are left in place for recovery. Back up the app and download important recordings; signatures establish integrity and issuer, not physical storage immortality.

## Optional paid naming

The classic page retains **Name this song**, which remains off until the owner separately connects their OpenAI API account. No payment or API call is requested while it is off. The existing two-cent original Ethereum PEPE flow and its separate ETH network fee remain documented in [JAZZ-NAMING.md](JAZZ-NAMING.md). Ordinary playback, voice and keepsakes do not require payments. Existing identities and signed vault/DVC formats are unchanged.

## Runtime and fallback

Home Assistant images include Piper Joe, FFmpeg, the eSpeak NG fallback and the lockfile-pinned native WebRTC package. The voice engine and model are verified during the build. The vendored VDO.Ninja SDK and native codec notices are in `jazz-stream-deps/`.

The Jazz room detects whether the Keeper has server radio enabled. When it is disabled, the room uses browser-local playback: the page must stay open and the computer awake, and its stations, likes and older browser recordings belong to that browser. The Home Assistant station renders on the Keeper and isolates the WebRTC worker so casting can reconnect independently of local listening. Internet outages can affect fresh reports and remote casting while the Pi continues generating music for local listeners.

See [VALIDATION.md](VALIDATION.md) for measured checks and remaining limits, and [RELEASES.md](RELEASES.md) for release changes. Physical speaker output, cross-network reception and overnight operation need their own evidence.
