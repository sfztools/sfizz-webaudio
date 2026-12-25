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
 *
 * @param {(bytes: Uint8Array) => void} receive
 * @param {(names: string[]) => void} changed called with the names of the devices
 */
export async function connectMidi(receive, changed) {
  access ??= navigator.requestMIDIAccess();
  const midi = await access.catch((error) => {
    access = undefined;
    throw error;
  });

  const listener = ({ data }) => receive(data);
  const update = () => {
    const inputs = [...midi.inputs.values()].filter((input) => input.state === 'connected');
    // Adding the same listener again does nothing
    for (const input of inputs) {
      input.addEventListener('midimessage', listener);
      input.open();
    }

    changed(inputs.map((input) => input.name));
  };
  midi.addEventListener('statechange', update);
  update();
}
