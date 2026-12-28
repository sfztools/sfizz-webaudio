// SPDX-License-Identifier: MIT

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keyboard } from '../web/keyboard.js';

function legacyRange(keys, keyswitches = [], minOctaves = 2) {
  const all = [...keys, ...keyswitches];
  if (all.length === 0)
    return [36, 96];

  const low = Math.min(...all);
  const high = Math.max(...all);
  if (high - low > 72) {
    if (keyswitches.length === 0)
      return [36, 96];

    const switchLow = Math.min(...keyswitches);
    const switchHigh = Math.max(...keyswitches);
    return [
      switchLow < 36 ? 12 * Math.floor(switchLow / 12) : 36,
      switchHigh > 96 ? Math.min(127, 12 * Math.ceil((switchHigh + 1) / 12) - 1) : 96,
    ];
  }

  const first = 12 * Math.floor(low / 12);
  const last = Math.max(first + 12 * minOctaves, 12 * Math.ceil((high + 1) / 12) - 1);
  return [first, Math.min(127, last)];
}

function seededRandom(seed) {
  return () => (seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32;
}

function randomInstrument(random) {
  return {
    keys: Array.from({ length: Math.floor(random() * 20) }, () => Math.floor(random() * 128)),
    switches: Array.from({ length: Math.floor(random() * 5) }, () => Math.floor(random() * 128)),
  };
}

test('legacy ranges are unchanged for fixed and 500 randomized instruments', () => {
  const random = seededRandom(0x12345678);
  const instruments = [
    { keys: [], switches: [] },
    { keys: [60], switches: [] },
    { keys: [48, 50, 52, 53, 55, 57, 59], switches: [] },
    { keys: Array.from({ length: 88 }, (_, i) => i + 21), switches: [] },
    { keys: [36, 96], switches: [12, 13] },
    { keys: [0], switches: [] },
    { keys: [127], switches: [] },
    ...Array.from({ length: 500 }, () => randomInstrument(random)),
  ];

  for (const { keys, switches } of instruments) {
    assert.deepEqual(Keyboard.chooseRange(keys, switches), legacyRange(keys, switches));
    for (const minimum of [2, 4])
      assert.deepEqual(Keyboard.chooseRange(keys, switches, minimum, null), legacyRange(keys, switches, minimum));
  }
});

test('500 randomized opt-in ranges contain every note and meet the minimum', () => {
  const random = seededRandom(0x87654321);
  for (let i = 0; i < 500; i++) {
    const { keys, switches } = randomInstrument(random);
    for (const [minimum, padding] of [[2, 0], [2, 1], [4, 0], [4, 1]]) {
      const [low, high] = Keyboard.chooseRange(keys, switches, minimum, padding);
      const context = { keys, switches, minimum, padding, low, high };
      assert.ok(Number.isInteger(low) && Number.isInteger(high), context);
      assert.ok(low >= 0 && high <= 127 && low <= high, context);
      assert.ok(low % 12 === 0, context);
      assert.ok(high - low >= Math.min(127, 12 * minimum), context);
      for (const note of [...keys, ...switches])
        assert.ok(note >= low && note <= high, { note, ...context });
    }
  }
});

test('every opt-in endpoint pair stays contained, bounded, and C-aligned', () => {
  for (const [minimum, padding] of [[2, 0], [4, 1], [2, 1], [4, 0], [0, 0], [1, 0], [2, 0.5]]) {
    for (let low = 0; low <= 127; low++) {
      for (let high = low; high <= 127; high++) {
        const [first, last] = Keyboard.chooseRange([low, high], [], minimum, padding);
        const valid = Number.isInteger(first) && Number.isInteger(last)
          && first >= 0 && last <= 127 && first % 12 === 0
          && first <= low && last >= high
          && last - first >= Math.min(127, 12 * minimum);
        assert.ok(valid, { low, high, minimum, padding, first, last });
      }
    }
  }
});

test('opt-in minimum spans are centered and include silent padding', () => {
  assert.deepEqual(Keyboard.chooseRange([60], [], 2, 0), [48, 72]);
  const desktop = Keyboard.chooseRange([60], [], 4, 1);
  assert.deepEqual(desktop, [36, 84]);
  assert.equal(desktop[1] - desktop[0], 48);
});

test('wide instruments expand instead of using the legacy fixed fallback', () => {
  const wide = Array.from({ length: 88 }, (_, i) => i + 21);
  assert.deepEqual(Keyboard.chooseRange(wide), [36, 96]);
  assert.deepEqual(Keyboard.chooseRange(wide, [], 4, 0), [12, 119]);
  assert.deepEqual(Keyboard.chooseRange(wide, [], 4, 1), [0, 127]);
});

test('top-of-MIDI ranges shift by whole octaves instead of breaking C alignment', () => {
  assert.deepEqual(Keyboard.chooseRange([120], [], 4, 1), [72, 127]);
  assert.deepEqual(Keyboard.chooseRange([84, 127], [], 4, 1), [48, 127]);
});

test('empty and MIDI-boundary instruments stay finite and in bounds', () => {
  for (const padding of [null, 0, 1]) {
    assert.deepEqual(Keyboard.chooseRange([], [], 4, padding), [36, 96]);
    for (const note of [0, 127]) {
      const [low, high] = Keyboard.chooseRange([note], [], 4, padding);
      assert.ok(low >= 0 && high <= 127 && note >= low && note <= high);
    }
  }
});
