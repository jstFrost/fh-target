"use strict";
// fh-target: list logic, kept free of game APIs so it can be tested.

// The highlighted action after scrolling by `delta`, wrapping both ways.
const step = (index, delta, count) => (count > 0 ? (((index + delta) % count) + count) % count : 0);

module.exports = { step };
