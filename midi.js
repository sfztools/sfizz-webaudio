// SPDX-License-Identifier: MIT

// The MIDI devices, which are the same for all the players of the page.

let access;

export const midiSupported = () => 'requestMIDIAccess' in navigator;

export async function midiAllowed() {
  try {
    return (await navigator.permissions.query({ name: 'midi' })).state === 'granted';
  } catch {
    return false;
  }
}

/**
 * Listen to all the devices, including those connected later.
 * Returns a function that stops notifying `changed`.
 *
 * @param {(event: MIDIMessageEvent) => void} receive
 * @param {(names: string[]) => void} changed called with the names of the devices
 * @returns {Promise<() => void>}
 */
export async function connectMidi(receive, changed) {
  access ??= navigator.requestMIDIAccess();
  const midi = await access.catch((error) => {
    access = undefined;
    throw error;
  });

  const update = () => {
    const inputs = [...midi.inputs.values()].filter((input) => input.state === 'connected');
    // Adding the same listener again does nothing
    for (const input of inputs) {
      input.addEventListener('midimessage', receive);
      input.open();
    }

    changed(inputs.map((input) => input.name));
  };
  midi.addEventListener('statechange', update);
  update();
  return () => midi.removeEventListener('statechange', update);
}
