/* =====================================================================
   cubejs (MIT) -- Kociemba two-phase solver, bolted onto the Cube model
   from cube.js.

   The idea: instead of searching the full ~4.3*10^19-state cube directly,
   split the search in two.
     Phase 1 finds a sequence that lands the cube in the subgroup where
     every corner is correctly twisted, every edge correctly flipped, and
     the four "equator" edges (FR/FL/BL/BR) sit in the middle slice --
     i.e. only U/D turns and half-turns of the other faces are needed to
     finish from there.
     Phase 2 solves the rest using only that restricted move set.
   Both phases are an IDA* search (iterative-deepening A*) guided by
   pruning tables: precomputed "at least N moves left" lower bounds for
   every reachable combination of coordinates, so the search can bail out
   of hopeless branches immediately instead of exploring them.
   ===================================================================== */
(function() {
  'use strict';

  const Cube = this.Cube || require('./cube');

  // Same face/corner/edge index conventions as cube.js -- this file has
  // its own copy since it's a separate closure (its own IIFE).
  const U = 0, R = 1, F = 2, D = 3, L = 4, B = 5;
  const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
  const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7,
        FR = 8, FL = 9, BL = 10, BR = 11;

  //# Small helpers used by the coordinate math below

  // n choose k -- how many ways to pick k items from n, used to encode/
  // decode "which slots hold our cubies" as a single number.
  function Cnk(n, k) {
    if (n < k) return 0;
    if (k > n / 2) k = n - k;
    let s = 1, i = n, j = 1;
    while (i !== n - k) { s *= i; s /= j; i--; j++; }
    return s;
  }

  function factorial(n) {
    let f = 1;
    for (let i = 2; i <= n; i++) f *= i;
    return f;
  }

  function max(a, b) { return a > b ? a : b; }

  // Shift array[l..r] left by one place (array[l] wraps around to array[r]).
  function rotateLeft(array, l, r) {
    const tmp = array[l];
    for (let i = l; i <= r - 1; i++) array[i] = array[i + 1];
    array[r] = tmp;
  }

  // Shift array[l..r] right by one place (array[r] wraps around to array[l]).
  function rotateRight(array, l, r) {
    const tmp = array[r];
    for (let i = r; i >= l + 1; i--) array[i] = array[i - 1];
    array[l] = tmp;
  }

  // Builds a getter/setter for one of the "permutation coordinate" families
  // used below: URFtoDLF, URtoUL, UBtoDF, URtoDF, FRtoBR. Each coordinate
  // packs two numbers into one index:
  //   - which (maxOur+1) of the (maxAll+1) cubie slots hold "our" cubies,
  //     as a combination number `a` (0 <= a < C(maxAll+1, maxOur+1))
  //   - how those cubies are ordered among themselves, as a permutation
  //     number `b` (0 <= b < (maxOur+1)!)
  //   index = a * maxB + b
  // Called with an index, it writes that state into the cube (setter, used
  // to rebuild a coordinate's cubie layout for move-table generation).
  // Called with no argument, it reads the cube's current state into an
  // index (getter, used while scanning/solving a real cube).
  function permutationIndex(context, start, end, fromEnd = false) {
    const maxOur = end - start;
    const maxB = factorial(maxOur + 1);
    const maxAll = context === 'corners' ? 7 : 11;
    const permName = context === 'corners' ? 'cp' : 'ep';
    const our = new Array(maxOur + 1).fill(0); // scratch, reused across calls

    return function(index) {
      const perm = this[permName];

      if (index != null) {
        // ---- setter ----
        for (let i = 0; i <= maxOur; i++) our[i] = i + start;

        let b = index % maxB;   // permutation part
        let a = index / maxB | 0; // combination part

        for (let i = 0; i <= maxAll; i++) perm[i] = -1; // clear all slots

        // Unrank the permutation part: b is a factorial-base number: its
        // digits, read one at a time, say how many rotations to apply.
        for (let j = 1; j <= maxOur; j++) {
          let k = b % (j + 1);
          b = b / (j + 1) | 0;
          while (k > 0) { rotateRight(our, 0, j); k--; }
        }

        // Unrank the combination part: place "our" cubies into the slots
        // that combination number `a` describes.
        let x = maxOur;
        if (fromEnd) {
          for (let j = 0; j <= maxAll; j++) {
            const c = Cnk(maxAll - j, x + 1);
            if (a - c >= 0) {
              perm[j] = our[maxOur - x];
              a -= c;
              x--;
            }
          }
        } else {
          for (let j = maxAll; j >= 0; j--) {
            const c = Cnk(j, x + 1);
            if (a - c >= 0) {
              perm[j] = our[x];
              a -= c;
              x--;
            }
          }
        }
        return this;
      } else {
        // ---- getter ----
        for (let i = 0; i <= maxOur; i++) our[i] = -1;

        let a = 0, b = 0, x = 0;

        // Rank the combination: find which slots hold cubies numbered
        // start..end, accumulating `a` and collecting those cubies (in
        // slot order) into `our`.
        if (fromEnd) {
          for (let j = maxAll; j >= 0; j--) {
            if (start <= perm[j] && perm[j] <= end) {
              a += Cnk(maxAll - j, x + 1);
              our[maxOur - x] = perm[j];
              x++;
            }
          }
        } else {
          for (let j = 0; j <= maxAll; j++) {
            if (start <= perm[j] && perm[j] <= end) {
              a += Cnk(j, x + 1);
              our[x] = perm[j];
              x++;
            }
          }
        }

        // Rank the permutation: repeatedly rotate `our` until position j
        // holds its sorted value, counting rotations as a factorial-base
        // digit of b.
        for (let j = maxOur; j >= 0; j--) {
          let k = 0;
          while (our[j] !== start + j) { rotateLeft(our, 0, j); k++; }
          b = (j + 1) * b + k;
        }
        return a * maxB + b;
      }
    };
  }

  // These become Cube.prototype methods (cube.twist(), cube.URFtoDLF(),
  // etc.) further down.
  const Include = {
    // The twist of the 8 corners, 0 <= twist < 3^7. The DRB corner's
    // orientation is fully determined by the other seven (a solvable
    // cube's corner twists always sum to a multiple of 3).
    twist: function(twist) {
      if (twist != null) {
        let parity = 0;
        for (let i = 6; i >= 0; i--) {
          const ori = twist % 3;
          twist = (twist / 3) | 0;
          this.co[i] = ori;
          parity += ori;
        }
        this.co[7] = (3 - parity % 3) % 3;
        return this;
      } else {
        let v = 0;
        for (let i = 0; i <= 6; i++) v = 3 * v + this.co[i];
        return v;
      }
    },
    // The flip of the 12 edges, 0 <= flip < 2^11. Same idea: the BR
    // edge's orientation is determined by the other eleven.
    flip: function(flip) {
      if (flip != null) {
        let parity = 0;
        for (let i = 10; i >= 0; i--) {
          const ori = flip % 2;
          flip = flip / 2 | 0;
          this.eo[i] = ori;
          parity += ori;
        }
        this.eo[11] = (2 - parity % 2) % 2;
        return this;
      } else {
        let v = 0;
        for (let i = 0; i <= 10; i++) v = 2 * v + this.eo[i];
        return v;
      }
    },
    // Parity of the corner permutation (count of out-of-order pairs, mod 2).
    cornerParity: function() {
      let s = 0;
      for (let i = DRB; i >= URF + 1; i--)
        for (let j = i - 1; j >= URF; j--)
          if (this.cp[j] > this.cp[i]) s++;
      return s % 2;
    },
    // Parity of the edge permutation. On a solvable cube this always
    // matches cornerParity.
    edgeParity: function() {
      let s = 0;
      for (let i = BR; i >= UR + 1; i--)
        for (let j = i - 1; j >= UR; j--)
          if (this.ep[j] > this.ep[i]) s++;
      return s % 2;
    },
    // Permutation of the six corners URF, UFL, ULB, UBR, DFR, DLF
    URFtoDLF: permutationIndex('corners', URF, DLF),
    // Permutation of the three edges UR, UF, UL
    URtoUL: permutationIndex('edges', UR, UL),
    // Permutation of the three edges UB, DR, DF
    UBtoDF: permutationIndex('edges', UB, DF),
    // Permutation of the six edges UR, UF, UL, UB, DR, DF (phase 2 only --
    // built by merging URtoUL and UBtoDF once phase 1 is done)
    URtoDF: permutationIndex('edges', UR, DF),
    // Permutation + position of the equator slice edges FR, FL, BL, BR
    FRtoBR: permutationIndex('edges', FR, BR, true),
  };
  Object.assign(Cube.prototype, Include);

  // Move tables: for every reachable value of a coordinate and every one
  // of the 18 moves, precompute the resulting coordinate. table[i] holds
  // 18 entries indexed face*3+power, one per possible move, so looking up
  // "coordinate i after move m" during the search is a single array read
  // instead of a full cube multiplication.
  function computeMoveTable(context, coord, size) {
    const apply = context === 'corners' ? 'cornerMultiply' : 'edgeMultiply';
    const cube = new Cube();
    const table = [];
    for (let i = 0; i <= size - 1; i++) {
      cube[coord](i); // set the cube to coordinate value i
      const row = [];
      for (let face = 0; face <= 5; face++) {
        const move = Cube.moves[face];
        // Applying the same face turn 1, 2 or 3 times gives the quarter,
        // half and three-quarter (= reverse quarter) results.
        for (let turn = 0; turn <= 2; turn++) {
          cube[apply](move);
          row.push(cube[coord]());
        }
        cube[apply](move); // 4th application restores the original state
      }
      table.push(row);
    }
    return table;
  }

  // Phase 2 searches a single URtoDF coordinate, but scanning a real cube
  // only gives us URtoUL and UBtoDF (the full URtoDF table would need
  // >650000 entries to cover all of phase 1, which isn't worth it since
  // phase 2 only ever needs it for already-phase-1-solved cubes). So at
  // the phase 1 -> phase 2 boundary, merge the two into one URtoDF value.
  const mergeURtoDF = (function() {
    // Scratch cubes reused across calls -- only their ep arrays matter here.
    const a = new Cube();
    const b = new Cube();
    return function(URtoUL, UBtoDF) {
      a.URtoUL(URtoUL);
      b.UBtoDF(UBtoDF);
      for (let i = 0; i <= 7; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) return -1; // the two coordinates disagree: invalid combination
          b.ep[i] = a.ep[i];
        }
      }
      return b.URtoDF();
    };
  })();

  const N_TWIST = 2187;      // 3^7 corner orientations
  const N_FLIP = 2048;       // 2^11 possible edge flips
  const N_PARITY = 2;        // 2 possible parities
  const N_FRtoBR = 11880;    // 12!/(12-4)! permutations of FR..BR edges
  const N_SLICE1 = 495;      // (12 choose 4) possible positions of FR..BR edges
  const N_SLICE2 = 24;       // 4! permutations of FR..BR edges in phase 2
  const N_URFtoDLF = 20160;  // 8!/(8-6)! permutations of URF..DLF corners
  const N_URtoDF = 20160;    // 8!/(8-6)! permutation of UR..DF edges in phase 2
  const N_URtoUL = 1320;     // 12!/(12-3)! permutations of UR..UL edges
  const N_UBtoDF = 1320;     // 12!/(12-3)! permutations of UB..DF edges

  Cube.moveTables = {
    // Small enough to just write out directly: does this move flip the
    // parity of the URF..DLF / UR..DF permutation coordinates or not.
    parity: [
      [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
      [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
    ],
    twist: null, flip: null, FRtoBR: null, URFtoDLF: null,
    URtoDF: null, URtoUL: null, UBtoDF: null, mergeURtoDF: null,
  };

  // Everything except `parity` above is computed on the fly (name -> [scope, size]).
  const moveTableParams = {
    twist: ['corners', N_TWIST],
    flip: ['edges', N_FLIP],
    FRtoBR: ['edges', N_FRtoBR],
    URFtoDLF: ['corners', N_URFtoDLF],
    URtoDF: ['edges', N_URtoDF],
    URtoUL: ['edges', N_URtoUL],
    UBtoDF: ['edges', N_UBtoDF],
    mergeURtoDF: [],
  };

  Cube.computeMoveTables = function(...tables) {
    if (tables.length === 0) tables = Object.keys(moveTableParams);
    for (const tableName of tables) {
      if (this.moveTables[tableName] !== null) continue; // already computed
      if (tableName === 'mergeURtoDF') {
        const table = [];
        for (let URtoUL = 0; URtoUL <= 335; URtoUL++) {
          const row = [];
          for (let UBtoDF = 0; UBtoDF <= 335; UBtoDF++) row.push(mergeURtoDF(URtoUL, UBtoDF));
          table.push(row);
        }
        this.moveTables.mergeURtoDF = table;
      } else {
        const [scope, size] = moveTableParams[tableName];
        this.moveTables[tableName] = computeMoveTable(scope, tableName, size);
      }
    }
    return this;
  };

  // Phase 1: every move is fair game.
  const allMoves1 = Array.from({ length: 18 }, (_, i) => i);

  // The valid next phase-1 moves given the last face turned: never repeat
  // the same face (that's just undoing/redoing part of the last move),
  // and always turn opposite faces in a fixed order (allow U..D, never
  // D..U) so the search doesn't waste time on equivalent move orders.
  const nextMoves1 = [];
  for (let lastFace = 0; lastFace <= 5; lastFace++) {
    const next = [];
    for (let face = 0; face <= 5; face++) {
      if (face !== lastFace && face !== lastFace - 3) {
        for (let power = 0; power <= 2; power++) next.push(face * 3 + power);
      }
    }
    nextMoves1.push(next);
  }

  // Phase 2: only U/D turns (any power) and half turns of the other faces
  // keep the phase-1 subgroup properties intact.
  const allMoves2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

  const nextMoves2 = [];
  for (let lastFace = 0; lastFace <= 5; lastFace++) {
    const next = [];
    for (let face = 0; face <= 5; face++) {
      if (face === lastFace || face === lastFace - 3) continue;
      const powers = (face === 0 || face === 3) ? [0, 1, 2] : [1];
      for (const power of powers) next.push(face * 3 + power);
    }
    nextMoves2.push(next);
  }

  // Pruning tables pack 8 values per 32-bit int, 4 bits (a nibble, 0-15)
  // each -- plenty since these "moves remaining" distances never get
  // anywhere near 15 in practice.
  function pruning(table, index, value) {
    const slot = index >> 3;
    const shift = (index % 8) << 2;
    if (value != null) {
      table[slot] &= ~(0xF << shift);
      table[slot] |= value << shift;
      return value;
    } else {
      return (table[slot] & (0xF << shift)) >>> shift;
    }
  }

  // Breadth-first fill of a pruning table: starting from the solved state
  // (index 0, depth 0), flood outward one move at a time, recording the
  // first (shortest) depth at which each coordinate combination is
  // reached. The result is an admissible IDA* heuristic: "at least this
  // many moves are needed from here."
  function computePruningTable(phase, size, currentCoords, nextIndex) {
    const table = new Array(Math.ceil(size / 8)).fill(0xFFFFFFFF); // all unvisited
    const moves = phase === 1 ? allMoves1 : allMoves2;

    let depth = 0;
    pruning(table, 0, depth);
    let done = 1;

    while (done !== size) {
      for (let index = 0; index <= size - 1; index++) {
        if (pruning(table, index) !== depth) continue;
        const current = currentCoords(index);
        for (const move of moves) {
          const next = nextIndex(current, move);
          if (pruning(table, next) === 0xF) {
            pruning(table, next, depth + 1);
            done++;
          }
        }
      }
      depth++;
    }
    return table;
  }

  Cube.pruningTables = {
    sliceTwist: null, sliceFlip: null, sliceURFtoDLFParity: null, sliceURtoDFParity: null,
  };

  const pruningTableParams = {
    // name: [phase, table size, index -> current coords, (current, move) -> next index]
    sliceTwist: [
      1,
      N_SLICE1 * N_TWIST,
      index => [index % N_SLICE1, index / N_SLICE1 | 0],
      (current, move) => {
        const [slice, twist] = current;
        const newSlice = Cube.moveTables.FRtoBR[slice * 24][move] / 24 | 0;
        const newTwist = Cube.moveTables.twist[twist][move];
        return newTwist * N_SLICE1 + newSlice;
      },
    ],
    sliceFlip: [
      1,
      N_SLICE1 * N_FLIP,
      index => [index % N_SLICE1, index / N_SLICE1 | 0],
      (current, move) => {
        const [slice, flip] = current;
        const newSlice = Cube.moveTables.FRtoBR[slice * 24][move] / 24 | 0;
        const newFlip = Cube.moveTables.flip[flip][move];
        return newFlip * N_SLICE1 + newSlice;
      },
    ],
    sliceURFtoDLFParity: [
      2,
      N_SLICE2 * N_URFtoDLF * N_PARITY,
      index => [index % 2, (index / 2 | 0) % N_SLICE2, (index / 2 | 0) / N_SLICE2 | 0],
      (current, move) => {
        const [parity, slice, URFtoDLF] = current;
        const newParity = Cube.moveTables.parity[parity][move];
        const newSlice = Cube.moveTables.FRtoBR[slice][move];
        const newURFtoDLF = Cube.moveTables.URFtoDLF[URFtoDLF][move];
        return (newURFtoDLF * N_SLICE2 + newSlice) * 2 + newParity;
      },
    ],
    sliceURtoDFParity: [
      2,
      N_SLICE2 * N_URtoDF * N_PARITY,
      index => [index % 2, (index / 2 | 0) % N_SLICE2, (index / 2 | 0) / N_SLICE2 | 0],
      (current, move) => {
        const [parity, slice, URtoDF] = current;
        const newParity = Cube.moveTables.parity[parity][move];
        const newSlice = Cube.moveTables.FRtoBR[slice][move];
        const newURtoDF = Cube.moveTables.URtoDF[URtoDF][move];
        return (newURtoDF * N_SLICE2 + newSlice) * 2 + newParity;
      },
    ],
  };

  Cube.computePruningTables = function(...tables) {
    if (tables.length === 0) tables = Object.keys(pruningTableParams);
    for (const tableName of tables) {
      if (this.pruningTables[tableName] !== null) continue; // already computed
      this.pruningTables[tableName] = computePruningTable(...pruningTableParams[tableName]);
    }
    return this;
  };

  // Call this once at startup (it takes a second or two) before solving
  // any cube -- it builds every move table and pruning table above.
  Cube.initSolver = function() {
    Cube.computeMoveTables();
    return Cube.computePruningTables();
  };

  // The actual two-phase IDA* search, assuming the cube is already in the
  // standard white-up/green-front orientation (see solve() below, which
  // handles arbitrary orientations by rotating first).
  Cube.prototype.solveUpright = function(maxDepth = 22) {
    // Full names for all 18 moves, e.g. U, U2, U'.
    const moveNames = (() => {
      const faceName = ['U', 'R', 'F', 'D', 'L', 'B'];
      const powerName = ['', '2', "'"];
      const result = [];
      for (let face = 0; face <= 5; face++)
        for (let power = 0; power <= 2; power++)
          result.push(faceName[face] + powerName[power]);
      return result;
    })();

    // One search node: a cube state expressed purely as coordinates (never
    // as a full Cube), plus a link back to its parent move so the solution
    // string can be reconstructed once a solved state is found.
    class State {
      constructor(cube) {
        this.parent = null;
        this.lastMove = null;
        this.depth = 0;
        if (cube) this.init(cube);
      }

      init(cube) {
        // Phase 1 coordinates
        this.flip = cube.flip();
        this.twist = cube.twist();
        this.slice = cube.FRtoBR() / N_SLICE2 | 0;
        // Phase 2 coordinates (only used once init2() re-derives them
        // along the actual found path -- see below)
        this.parity = cube.cornerParity();
        this.URFtoDLF = cube.URFtoDLF();
        this.FRtoBR = cube.FRtoBR();
        this.URtoUL = cube.URtoUL();
        this.UBtoDF = cube.UBtoDF();
        return this;
      }

      solution() {
        return this.parent ? this.parent.solution() + moveNames[this.lastMove] + ' ' : '';
      }

      move(table, index, mv) { return Cube.moveTables[table][index][mv]; }
      pruning(table, index) { return pruning(Cube.pruningTables[table], index); }

      //# Phase 1

      moves1() {
        return this.lastMove !== null ? nextMoves1[this.lastMove / 3 | 0] : allMoves1;
      }

      // Admissible IDA* heuristic: the true distance to the end of phase 1
      // is at least what either pruning table alone says, so their max is
      // a tighter (still safe) lower bound than using just one.
      minDist1() {
        const d1 = this.pruning('sliceFlip', N_SLICE1 * this.flip + this.slice);
        const d2 = this.pruning('sliceTwist', N_SLICE1 * this.twist + this.slice);
        return max(d1, d2);
      }

      next1(mv) {
        const next = freeStates.pop();
        next.parent = this;
        next.lastMove = mv;
        next.depth = this.depth + 1;
        next.flip = this.move('flip', this.flip, mv);
        next.twist = this.move('twist', this.twist, mv);
        next.slice = this.move('FRtoBR', this.slice * 24, mv) / 24 | 0;
        return next;
      }

      //# Phase 2

      moves2() {
        return this.lastMove !== null ? nextMoves2[this.lastMove / 3 | 0] : allMoves2;
      }

      minDist2() {
        const index1 = (N_SLICE2 * this.URtoDF + this.FRtoBR) * N_PARITY + this.parity;
        const d1 = this.pruning('sliceURtoDFParity', index1);
        const index2 = (N_SLICE2 * this.URFtoDLF + this.FRtoBR) * N_PARITY + this.parity;
        const d2 = this.pruning('sliceURFtoDLFParity', index2);
        return max(d1, d2);
      }

      // Phase 1 only tracks flip/twist/slice, so once it ends, walk back
      // up to the root recomputing the phase-2 coordinates move by move,
      // then merge URtoUL/UBtoDF into the single URtoDF phase 2 needs.
      init2(top = true) {
        if (this.parent === null) return;
        this.parent.init2(false);
        this.URFtoDLF = this.move('URFtoDLF', this.parent.URFtoDLF, this.lastMove);
        this.FRtoBR = this.move('FRtoBR', this.parent.FRtoBR, this.lastMove);
        this.parity = this.move('parity', this.parent.parity, this.lastMove);
        this.URtoUL = this.move('URtoUL', this.parent.URtoUL, this.lastMove);
        this.UBtoDF = this.move('UBtoDF', this.parent.UBtoDF, this.lastMove);
        if (top) this.URtoDF = this.move('mergeURtoDF', this.URtoUL, this.UBtoDF);
      }

      next2(mv) {
        const next = freeStates.pop();
        next.parent = this;
        next.lastMove = mv;
        next.depth = this.depth + 1;
        next.URFtoDLF = this.move('URFtoDLF', this.URFtoDLF, mv);
        next.FRtoBR = this.move('FRtoBR', this.FRtoBR, mv);
        next.parity = this.move('parity', this.parity, mv);
        next.URtoDF = this.move('URtoDF', this.URtoDF, mv);
        return next;
      }
    }

    let solution = null;

    // Iterative deepening: try depth 1, 2, 3... until phase1() reports a
    // solution, so the first one found is always shortest for that depth.
    function phase1search(state) {
      for (let depth = 1; depth <= maxDepth; depth++) {
        phase1(state, depth);
        if (solution !== null) break;
      }
    }

    function phase1(state, depth) {
      if (depth === 0) {
        if (state.minDist1() === 0) {
          // Don't let phase 1 end on a move that's also legal in phase 2
          // -- otherwise phase 2's first move could just repeat it.
          if (state.lastMove === null || !allMoves2.includes(state.lastMove)) {
            phase2search(state);
          }
        }
        return;
      }
      if (state.minDist1() <= depth) {
        for (const mv of state.moves1()) {
          const next = state.next1(mv);
          phase1(next, depth - 1);
          freeStates.push(next);
          if (solution !== null) break;
        }
      }
    }

    function phase2search(state) {
      state.init2();
      for (let depth = 1; depth <= maxDepth - state.depth; depth++) {
        phase2(state, depth);
        if (solution !== null) break;
      }
    }

    function phase2(state, depth) {
      if (depth === 0) {
        if (state.minDist2() === 0) solution = state.solution();
        return;
      }
      if (state.minDist2() <= depth) {
        for (const mv of state.moves2()) {
          const next = state.next2(mv);
          phase2(next, depth - 1);
          freeStates.push(next);
          if (solution !== null) break;
        }
      }
    }

    // A pool of reusable State objects (one per possible move on the
    // active search path, plus the root) so deep recursive search doesn't
    // allocate a fresh object on every node.
    const freeStates = [];
    for (let i = 0; i <= maxDepth + 1; i++) freeStates.push(new State());

    const state = freeStates.pop().init(this);
    phase1search(state);
    freeStates.push(state);

    // Trim the trailing space left after the last move name.
    if (solution.length > 0) solution = solution.substring(0, solution.length - 1);
    return solution;
  };

  const faceNums = { U: 0, R: 1, F: 2, D: 3, L: 4, B: 5 };
  const faceNames = { 0: 'U', 1: 'R', 2: 'F', 3: 'D', 4: 'L', 5: 'B' };

  // Solves the cube in whatever orientation it's currently in: rotate the
  // whole cube (as a physical object, not a move) to the standard
  // white-up/green-front frame, solve that, then translate the move names
  // back to the cube's actual orientation.
  Cube.prototype.solve = function(maxDepth = 22) {
    const clone = this.clone();
    const upright = clone.upright();
    clone.move(upright);

    // Where each face ends up after that same whole-cube rotation, so the
    // solution's move names can be translated back afterwards.
    const rotation = new Cube().move(upright).center;

    const uprightSolution = clone.solveUpright(maxDepth);

    const solution = [];
    for (const mv of uprightSolution.split(' ')) {
      solution.push(faceNames[rotation[faceNums[mv[0]]]]);
      if (mv.length > 1) solution[solution.length - 1] += mv[1];
    }
    return solution.join(' ');
  };

  // A random scramble is just the inverse of the solution to a random cube.
  Cube.scramble = function() {
    return Cube.inverse(Cube.random().solve());
  };
}).call(this);
