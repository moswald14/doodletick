// SPDX-License-Identifier: GPL-3.0-only
const chadLines = [
  'The drummer brought brushes. We’re expecting a clean sweep.',
  'We found the pocket. Please leave it where you found it.',
  'That turnaround took the scenic route.',
  'If the bass walks off, assume it’s still keeping time.',
  'That rest was doing a lot of work.',
  'We tried taking five. Somebody counted us back in.',
  'That chord had a lot to get off its chest.',
  'The piano takes requests. It mostly requests more piano.',
  'That flat was intentional. The rent is another story.',
  'Our sheet music has a dress code. Everything’s in flats.',
  'The band has a plan. It’s penciled in.',
  'The one is around here somewhere.',
  'The bass walked into a bar. Then three more.',
  'There’s a whole meeting happening on beats two and four.',
  'The ceiling is low. We make up for it with extensions.',
  'We go easy on the cymbals. They have a lot to carry.',
  'The last chord is still deciding how it feels.',
  'We rehearsed the part where it sounds spontaneous.',
  'The band gets paid by the chord. That explains the ninths.',
  'This room takes its coffee with a little swing.',
  'That piano voicing has a nice view.',
  'That little gap belongs to the drummer.',
  'The bass player knows a shortcut through this tune.',
  'I asked for a quick sound check. We’re still in the bridge.',
  'This one started as a sound check and stuck around.',
  'The stage is small, so the notes have to take turns.',
  'The drummer counts in four. The coffee comes in doubles.',
  'The piano left the back door open for the bass.',
  'That turnaround came back with a story.',
  'The tenor plays better after everybody stops looking at it.',
  'I’d tell you where the melody went, but it asked for a minute.',
  'Somebody let that cymbal finish its sentence.',
  'The bassist took the stairs again.',
  'I hear a little rain in those brushes.',
  'The piano is taking the long way back home.',
  'Some nights the band gets quiet enough to hear the room.',
  'The next note can wait a second.',
  'The drummer was about to say something. I think that was it.',
  'The tenor’s been saving that one.',
  'A good bass line makes the whole room lean forward.',
  'That piano chord is still warm.',
  'A few notes go a long way this time of night.',
  'The band can hear you tapping your foot.',
  'Keep your spot. We’re right where we mean to be.',
  'The drummer saved the soft brushes for this tune.',
  'The tenor’s leaving a little air between the notes.',
  'I might put the kettle on during this one.',
  'Pull up a chair. We’ll be here a while.'
];

export function createChadLines() {
  let remaining = [], previous;
  return () => {
    if (!remaining.length) remaining = [...chadLines];
    let index = Math.floor(Math.random() * remaining.length);
    if (remaining[index] === previous) index = (index + 1) % remaining.length;
    [previous] = remaining.splice(index, 1);
    return previous;
  };
}
