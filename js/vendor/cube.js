/* =====================================================================
   cubejs (MIT) -- cubie-level Rubik's cube model.

   A cube's state is stored the way speedcubing theory describes it, not
   as 54 sticker colours: 6 centers (fixed, just for tracking which way
   the cube is held), 8 corner cubies and 12 edge cubies. Each cubie has
   a permutation (which physical piece sits in slot i) and, for corners
   and edges, an orientation (twisted/flipped or not). Moves are just
   permutation multiplication, which is what makes the whole thing fast.

   This file only knows how to represent a cube and apply moves to it.
   The actual Kociemba two-phase solving algorithm lives in solve.js.
   ===================================================================== */
(function() {
  'use strict';

  // Face indices: which of the 6 center stickers a cubie sits next to.
  const U = 0, R = 1, F = 2, D = 3, L = 4, B = 5;

  // Corner cubie indices, named by the three faces they touch (U/D first).
  const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;

  // Edge cubie indices, same naming convention.
  const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7,
        FR = 8, FL = 9, BL = 10, BR = 11;

  // Where each cubie's stickers land in a flat 54-character facelet string:
  // 9 facelets per face, laid out U R F D L B, each face numbered 1-9
  // (row-major, reading like a book). These tables translate between that
  // sticker-string view and the cubie-permutation view used everywhere else.
  const [centerFacelet, cornerFacelet, edgeFacelet] = (() => {
    const onU = n => n - 1;
    const onR = n => onU(9) + n;
    const onF = n => onR(9) + n;
    const onD = n => onF(9) + n;
    const onL = n => onD(9) + n;
    const onB = n => onL(9) + n;
    return [
      // one center facelet per face, in U R F D L B order
      [4, 13, 22, 31, 40, 49],
      // 3 facelets per corner, in URF UFL ULB UBR DFR DLF DBL DRB order
      [
        [onU(9), onR(1), onF(3)],
        [onU(7), onF(1), onL(3)],
        [onU(1), onL(1), onB(3)],
        [onU(3), onB(1), onR(3)],
        [onD(3), onF(9), onR(7)],
        [onD(1), onL(9), onF(7)],
        [onD(7), onB(9), onL(7)],
        [onD(9), onR(9), onB(7)],
      ],
      // 2 facelets per edge, in UR UF UL UB DR DF DL DB FR FL BL BR order
      [
        [onU(6), onR(2)],
        [onU(8), onF(2)],
        [onU(4), onL(2)],
        [onU(2), onB(2)],
        [onD(6), onR(8)],
        [onD(2), onF(8)],
        [onD(4), onL(8)],
        [onD(8), onB(8)],
        [onF(6), onR(4)],
        [onF(4), onL(6)],
        [onB(6), onL(4)],
        [onB(4), onR(6)],
      ],
    ];
  })();

  // The colour each face/corner/edge shows when the cube is solved, indexed
  // the same way as the facelet tables above.
  const centerColor = ['U', 'R', 'F', 'D', 'L', 'B'];
  const cornerColor = [
    ['U', 'R', 'F'], ['U', 'F', 'L'], ['U', 'L', 'B'], ['U', 'B', 'R'],
    ['D', 'F', 'R'], ['D', 'L', 'F'], ['D', 'B', 'L'], ['D', 'R', 'B'],
  ];
  const edgeColor = [
    ['U', 'R'], ['U', 'F'], ['U', 'L'], ['U', 'B'],
    ['D', 'R'], ['D', 'F'], ['D', 'L'], ['D', 'B'],
    ['F', 'R'], ['F', 'L'], ['B', 'L'], ['B', 'R'],
  ];

  let faceNums, faceNames, parseAlg; // filled in further down, used by Cube

  class Cube {
    constructor(other) {
      if (other != null) this.init(other);
      else this.identity();
      // Scratch buffers reused by multiply() so applying a move doesn't
      // allocate new arrays every time.
      this.newCenter = new Array(6).fill(0);
      this.newCp = new Array(8).fill(0);
      this.newEp = new Array(12).fill(0);
      this.newCo = new Array(8).fill(0);
      this.newEo = new Array(12).fill(0);
    }

    init(state) {
      this.center = state.center.slice(0);
      this.co = state.co.slice(0);
      this.ep = state.ep.slice(0);
      this.cp = state.cp.slice(0);
      this.eo = state.eo.slice(0);
      return this.eo;
    }

    identity() {
      this.center = [0, 1, 2, 3, 4, 5];
      this.cp = [0, 1, 2, 3, 4, 5, 6, 7];
      this.co = new Array(8).fill(0);
      this.ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      this.eo = new Array(12).fill(0);
      return this.eo;
    }

    toJSON() {
      return { center: this.center, cp: this.cp, co: this.co, ep: this.ep, eo: this.eo };
    }

    // Render the current state as a 54-character facelet string (U R F D L B).
    asString() {
      const result = [];
      for (let i = 0; i <= 5; i++) result[9 * i + 4] = centerColor[this.center[i]];
      for (let i = 0; i <= 7; i++) {
        const corner = this.cp[i], ori = this.co[i];
        for (let n = 0; n <= 2; n++) result[cornerFacelet[i][(n + ori) % 3]] = cornerColor[corner][n];
      }
      for (let i = 0; i <= 11; i++) {
        const edge = this.ep[i], ori = this.eo[i];
        for (let n = 0; n <= 1; n++) result[edgeFacelet[i][(n + ori) % 2]] = edgeColor[edge][n];
      }
      return result.join('');
    }

    // Parse a facelet string (as produced by asString()) back into cubies.
    static fromString(str) {
      const cube = new Cube();

      for (let i = 0; i <= 5; i++)
        for (let j = 0; j <= 5; j++)
          if (str[9 * i + 4] === centerColor[j]) cube.center[i] = j;

      for (let i = 0; i <= 7; i++) {
        // Find which of the corner's 3 stickers touches U or D -- that
        // tells us how far it's twisted from the solved orientation.
        let ori;
        for (ori = 0; ori <= 2; ori++) {
          const sticker = str[cornerFacelet[i][ori]];
          if (sticker === 'U' || sticker === 'D') break;
        }
        const col1 = str[cornerFacelet[i][(ori + 1) % 3]];
        const col2 = str[cornerFacelet[i][(ori + 2) % 3]];
        for (let j = 0; j <= 7; j++) {
          if (col1 === cornerColor[j][1] && col2 === cornerColor[j][2]) {
            cube.cp[i] = j;
            cube.co[i] = ori % 3;
          }
        }
      }

      for (let i = 0; i <= 11; i++) {
        for (let j = 0; j <= 11; j++) {
          if (str[edgeFacelet[i][0]] === edgeColor[j][0] && str[edgeFacelet[i][1]] === edgeColor[j][1]) {
            cube.ep[i] = j; cube.eo[i] = 0; break;
          }
          if (str[edgeFacelet[i][0]] === edgeColor[j][1] && str[edgeFacelet[i][1]] === edgeColor[j][0]) {
            cube.ep[i] = j; cube.eo[i] = 1; break;
          }
        }
      }

      return cube;
    }

    clone() {
      return new Cube(this.toJSON());
    }

    static random() {
      return new Cube().randomize();
    }

    // True if the cube is solved in ANY whole-cube orientation (it doesn't
    // have to be sitting white-up/green-front).
    isSolved() {
      const clone = this.clone();
      clone.move(clone.upright());
      for (let cent = 0; cent <= 5; cent++) if (clone.center[cent] !== cent) return false;
      for (let c = 0; c <= 7; c++) if (clone.cp[c] !== c || clone.co[c] !== 0) return false;
      for (let e = 0; e <= 11; e++) if (clone.ep[e] !== e || clone.eo[e] !== 0) return false;
      return true;
    }

    // this = this * other, restricted to centers.
    centerMultiply(other) {
      for (let to = 0; to <= 5; to++) {
        const from = other.center[to];
        this.newCenter[to] = this.center[from];
      }
      [this.center, this.newCenter] = [this.newCenter, this.center];
      return this;
    }

    // this = this * other, restricted to corners (permutation + orientation).
    cornerMultiply(other) {
      for (let to = 0; to <= 7; to++) {
        const from = other.cp[to];
        this.newCp[to] = this.cp[from];
        this.newCo[to] = (this.co[from] + other.co[to]) % 3;
      }
      [this.cp, this.newCp] = [this.newCp, this.cp];
      [this.co, this.newCo] = [this.newCo, this.co];
      return this;
    }

    // this = this * other, restricted to edges (permutation + orientation).
    edgeMultiply(other) {
      for (let to = 0; to <= 11; to++) {
        const from = other.ep[to];
        this.newEp[to] = this.ep[from];
        this.newEo[to] = (this.eo[from] + other.eo[to]) % 2;
      }
      [this.ep, this.newEp] = [this.newEp, this.ep];
      [this.eo, this.newEo] = [this.newEo, this.eo];
      return this;
    }

    // Applying a move to a cube is the same as multiplying its state by
    // the move's own "cube state" (see Cube.moves below) -- composing
    // permutations this way is what makes move application O(1)-ish
    // instead of simulating physical rotation every time.
    multiply(other) {
      this.centerMultiply(other);
      this.cornerMultiply(other);
      this.edgeMultiply(other);
      return this;
    }

    // Apply a move, a whole algorithm string ("R U R' U'"), or an array
    // of pre-parsed move codes.
    move(arg) {
      for (const mv of parseAlg(arg)) {
        const face = mv / 3 | 0;
        const power = mv % 3;
        // power 0/1/2 = quarter/half/three-quarter turn, so just apply
        // the base move (power + 1) times.
        for (let x = 0; x <= power; x++) this.multiply(Cube.moves[face]);
      }
      return this;
    }

    // Figure out the whole-cube rotation (x/y/z) needed to bring this
    // cube to the standard white-up, green-front orientation, without
    // touching any stickers relative to each other.
    upright() {
      const clone = this.clone();
      const result = [];

      let i;
      for (i = 0; i <= 5; i++) if (clone.center[i] === F) break;
      switch (i) {
        case D: result.push('x'); break;
        case U: result.push("x'"); break;
        case B: result.push('x2'); break;
        case R: result.push('y'); break;
        case L: result.push("y'"); break;
      }
      if (result.length) clone.move(result[0]);

      let j;
      for (j = 0; j <= 5; j++) if (clone.center[j] === U) break;
      switch (j) {
        case L: result.push('z'); break;
        case R: result.push("z'"); break;
        case D: result.push('z2'); break;
      }

      return result.join(' ');
    }

    // Reverse an algorithm: reverse the move order and invert each move
    // (a half turn is its own inverse; quarter turns swap direction).
    static inverse(arg) {
      const result = parseAlg(arg).map(mv => {
        const face = mv / 3 | 0;
        const power = mv % 3;
        return face * 3 + -(power - 1) + 1; // 0<->2, 1 stays 1
      });
      result.reverse();

      if (typeof arg === 'string') {
        let str = '';
        for (const mv of result) {
          const face = mv / 3 | 0;
          const power = mv % 3;
          str += faceNames[face];
          if (power === 1) str += '2';
          else if (power === 2) str += "'";
          str += ' ';
        }
        return str.substring(0, str.length - 1);
      } else if (arg.length != null) {
        return result;
      } else {
        return result[0];
      }
    }
  }

  Cube.prototype.randomize = (function() {
    const randint = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

    // Fisher-Yates, in place.
    const shuffle = array => {
      let i = array.length;
      while (i !== 0) {
        const j = randint(0, i - 1);
        i--;
        [array[i], array[j]] = [array[j], array[i]];
      }
    };

    // Decomposes a permutation into cycles and sums (cycleLength + 1) per
    // cycle. The textbook "swaps to sort" count is (cycleLength - 1), but
    // since the two formulas differ by exactly 2 per cycle, they always
    // agree on parity (even/odd) -- which is all arePermutationsValid needs.
    const getNumSwaps = arr => {
      const seen = new Array(arr.length).fill(false);
      let numSwaps = 0;
      while (true) {
        let cur = -1;
        for (let i = 0; i < arr.length; i++) if (!seen[i]) { cur = i; break; }
        if (cur === -1) break;
        let cycleLength = 0;
        while (!seen[cur]) {
          seen[cur] = true;
          cycleLength++;
          cur = arr[cur];
        }
        numSwaps += cycleLength + 1;
      }
      return numSwaps;
    };

    // A cube is only physically possible to scramble into if the corner
    // and edge permutations have matching parity.
    const arePermutationsValid = (cp, ep) => (getNumSwaps(ep) + getNumSwaps(cp)) % 2 === 0;

    const generateValidRandomPermutation = (cp, ep) => {
      // Each shuffle has roughly even odds of landing on a valid (matching
      // parity) pair, so in practice this only ever loops a couple of times.
      do {
        shuffle(ep);
        shuffle(cp);
      } while (!arePermutationsValid(cp, ep));
    };

    const randomizeOrientation = (arr, numOrientations) => {
      for (let i = 0; i < arr.length; i++) arr[i] = randint(0, numOrientations - 1);
    };

    const isOrientationValid = (arr, numOrientations) =>
      arr.reduce((a, b) => a + b) % numOrientations === 0;

    // Corner twists must sum to a multiple of 3 and edge flips to a
    // multiple of 2 for the same "physically possible" reason as above.
    const generateValidRandomOrientation = (co, eo) => {
      do { randomizeOrientation(co, 3); } while (!isOrientationValid(co, 3));
      do { randomizeOrientation(eo, 2); } while (!isOrientationValid(eo, 2));
    };

    return function randomize() {
      generateValidRandomPermutation(this.cp, this.ep);
      generateValidRandomOrientation(this.co, this.eo);
      return this;
    };
  })();

  // Each entry is "what happens to a solved cube's state after this move",
  // expressed as: where each center/corner/edge cubie moves to (cp/ep) and
  // how much it twists/flips (co/eo). Applying a move to any cube is just
  // multiplying its state by the matching entry here (see multiply() above).
  Cube.moves = [
    { // U
      center: [0, 1, 2, 3, 4, 5],
      cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB],
      co: [0, 0, 0, 0, 0, 0, 0, 0],
      ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR],
      eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    },
    { // R
      center: [0, 1, 2, 3, 4, 5],
      cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR],
      co: [2, 0, 0, 1, 1, 0, 0, 2],
      ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR],
      eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    },
    { // F
      center: [0, 1, 2, 3, 4, 5],
      cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB],
      co: [1, 2, 0, 0, 2, 1, 0, 0],
      ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR],
      eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
    },
    { // D
      center: [0, 1, 2, 3, 4, 5],
      cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR],
      co: [0, 0, 0, 0, 0, 0, 0, 0],
      ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR],
      eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    },
    { // L
      center: [0, 1, 2, 3, 4, 5],
      cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB],
      co: [0, 1, 2, 0, 0, 2, 1, 0],
      ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR],
      eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    },
    { // B
      center: [0, 1, 2, 3, 4, 5],
      cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL],
      co: [0, 0, 1, 2, 0, 0, 2, 1],
      ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB],
      eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
    },
    { // E (middle layer, parallel to U/D)
      center: [U, F, L, D, B, R],
      cp: [URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB],
      co: [0, 0, 0, 0, 0, 0, 0, 0],
      ep: [UR, UF, UL, UB, DR, DF, DL, DB, FL, BL, BR, FR],
      eo: [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1],
    },
    { // M (middle layer, parallel to R/L)
      center: [B, R, U, F, L, D],
      cp: [URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB],
      co: [0, 0, 0, 0, 0, 0, 0, 0],
      ep: [UR, UB, UL, DB, DR, UF, DL, DF, FR, FL, BL, BR],
      eo: [0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0],
    },
    { // S (middle layer, parallel to F/B)
      center: [L, U, F, R, D, B],
      cp: [URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB],
      co: [0, 0, 0, 0, 0, 0, 0, 0],
      ep: [UL, UF, DL, UB, UR, DF, DR, DB, FR, FL, BL, BR],
      eo: [1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0],
    },
  ];

  faceNums = {
    U: 0, R: 1, F: 2, D: 3, L: 4, B: 5, E: 6, M: 7, S: 8,
    x: 9, y: 10, z: 11, u: 12, r: 13, f: 14, d: 15, l: 16, b: 17,
  };

  faceNames = {
    0: 'U', 1: 'R', 2: 'F', 3: 'D', 4: 'L', 5: 'B',
    6: 'E', 7: 'M', 8: 'S', 9: 'x', 10: 'y', 11: 'z',
    12: 'u', 13: 'r', 14: 'f', 15: 'd', 16: 'l', 17: 'b',
  };

  // Turn an algorithm string (or a single move / array already in move-code
  // form) into an array of move codes: face * 3 + power, power 0/1/2 for
  // clockwise/half/counter-clockwise.
  parseAlg = function(arg) {
    if (typeof arg === 'string') {
      return arg.split(/\s+/).filter(part => part.length > 0).map(part => {
        if (part.length > 2) throw new Error(`Invalid move: ${part}`);
        const face = faceNums[part[0]];
        if (face === undefined) throw new Error(`Invalid move: ${part}`);
        let power;
        if (part.length === 1) power = 0;
        else if (part[1] === '2') power = 1;
        else if (part[1] === "'") power = 2;
        else throw new Error(`Invalid move: ${part}`);
        return face * 3 + power;
      });
    } else if (arg.length != null) {
      return arg; // already an array of move codes
    } else {
      return [arg]; // a single move code
    }
  };

  // Whole-cube rotations (x/y/z) and wide moves (u/r/f/d/l/b) aren't
  // fundamental turns -- they're combinations of a face turn and a slice
  // move. The easiest way to get their exact cubie-level effect right is
  // to just perform the combination on a solved cube and record the result,
  // rather than hand-deriving another cp/co/ep/eo table.
  Cube.moves.push(new Cube().move("R M' L'").toJSON()); // x
  Cube.moves.push(new Cube().move("U E' D'").toJSON()); // y
  Cube.moves.push(new Cube().move("F S B'").toJSON());  // z
  Cube.moves.push(new Cube().move("U E'").toJSON());    // u
  Cube.moves.push(new Cube().move("R M'").toJSON());    // r
  Cube.moves.push(new Cube().move("F S").toJSON());     // f
  Cube.moves.push(new Cube().move("D E").toJSON());     // d
  Cube.moves.push(new Cube().move("L M").toJSON());     // l
  Cube.moves.push(new Cube().move("B S'").toJSON());    // b

  if (typeof module !== 'undefined' && module !== null) {
    module.exports = Cube;
  } else {
    this.Cube = Cube;
  }
}).call(this);
