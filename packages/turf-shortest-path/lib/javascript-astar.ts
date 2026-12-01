// javascript-astar 0.4.1
// http://github.com/bgrins/javascript-astar
// Freely distributable under the MIT License.
// Implements the astar search algorithm in javascript using a Binary Heap.
// Includes Binary Heap (with modifications) from Marijn Haverbeke.
// http://eloquentjavascript.net/appendix2.html

function pathTo(node: GridNode) {
  var curr = node,
    path = [];
  while (curr.parent) {
    path.unshift(curr);
    curr = curr.parent;
  }
  return path;
}

function getHeap() {
  return new BinaryHeap<GridNode>(function (node) {
    return node.f;
  });
}

/**
 * Astar
 * @private
 */
export var astar = {
  /**
   * Perform an A* Search on a graph given a start and end node.
   *
   * @private
   * @memberof astar
   * @param {Graph} graph Graph
   * @param {GridNode} start Start
   * @param {GridNode} end End
   * @param {Object} [options] Options
   * @param {bool} [options.closest] Specifies whether to return the path to the closest node if the target is unreachable.
   * @param {Function} [options.heuristic] Heuristic function (see astar.heuristics).
   * @returns {Object} Search
   */
  search: function (
    graph: Graph,
    start: GridNode,
    end: GridNode,
    options: {
      closest?: boolean;
      heuristic?: (
        pos0: { x: number; y: number },
        pos1: { x: number; y: number }
      ) => number;
    } = {}
  ) {
    graph.cleanDirty();
    options = options || {};
    var heuristic =
        options.heuristic ||
        (graph.diagonal
          ? astar.heuristics.diagonal
          : astar.heuristics.manhattan),
      closest = options.closest ?? false;

    var openHeap = getHeap(),
      closestNode = start; // set the start node to be the closest if required

    start.h = heuristic(start, end);
    graph.markDirty(start);

    openHeap.push(start);

    while (openHeap.size() > 0) {
      // Grab the lowest f(x) to process next.  Heap keeps this sorted for us.
      var currentNode = openHeap.pop();

      // End case -- result has been found, return the traced path.
      if (currentNode === end) {
        return pathTo(currentNode);
      }

      // Normal case -- move currentNode from open to closed, process each of its neighbors.
      currentNode.closed = true;

      // Find all neighbors for the current node.
      var neighbors = graph.neighbors(currentNode);

      for (var i = 0, il = neighbors.length; i < il; ++i) {
        var neighbor = neighbors[i];

        if (neighbor.closed || neighbor.isWall()) {
          // Not a valid node to process, skip to next neighbor.
          continue;
        }

        // The g score is the shortest distance from start to current node.
        // We need to check if the path we have arrived at this neighbor is the shortest one we have seen yet.
        var gScore = currentNode.g + neighbor.getCost(currentNode),
          beenVisited = neighbor.visited;

        if (!beenVisited || gScore < neighbor.g) {
          // Found an optimal (so far) path to this node.  Take score for node to see how good it is.
          var isDiag =
            neighbor.x !== currentNode.x && neighbor.y !== currentNode.y;
          neighbor.visited = true;
          neighbor.parent = currentNode;
          neighbor.h = neighbor.h || heuristic(neighbor, end);
          neighbor.gCard = currentNode.gCard + (isDiag ? 0 : neighbor.weight);
          neighbor.gDiag = currentNode.gDiag + (isDiag ? neighbor.weight : 0);
          neighbor.g = gScore;
          if (!options.heuristic && graph.diagonal) {
            var d1 = Math.abs(end.x - neighbor.x);
            var d2 = Math.abs(end.y - neighbor.y);
            var hDiag = Math.min(d1, d2);
            neighbor.hDiag = hDiag;
            neighbor.f =
              neighbor.gCard +
              Math.abs(d1 - d2) +
              (neighbor.gDiag + hDiag) * Math.SQRT2;
          } else {
            neighbor.hDiag = neighbor.h;
            neighbor.f = neighbor.g + neighbor.h;
          }
          graph.markDirty(neighbor);
          if (closest) {
            // If the neighbour is closer than the current closestNode or if it's equally close but has
            // a cheaper path than the current closest node then it becomes the closest node
            if (
              neighbor.h < closestNode.h ||
              (neighbor.h === closestNode.h && neighbor.g < closestNode.g)
            ) {
              closestNode = neighbor;
            }
          }

          if (!beenVisited) {
            // Pushing to heap will put it in proper place based on the 'f' value.
            openHeap.push(neighbor);
          } else {
            // Already seen the node, but since it has been rescored we need to reorder it in the heap
            openHeap.rescoreElement(neighbor);
          }
        }
      }
    }

    if (closest) {
      return pathTo(closestNode);
    }

    // No result was found - empty array signifies failure to find path.
    return [];
  },
  // See list of heuristics: http://theory.stanford.edu/~amitp/GameProgramming/Heuristics.html
  heuristics: {
    manhattan: function (
      pos0: { x: number; y: number },
      pos1: { x: number; y: number }
    ) {
      var d1 = Math.abs(pos1.x - pos0.x);
      var d2 = Math.abs(pos1.y - pos0.y);
      return d1 + d2;
    },
    diagonal: function (
      pos0: { x: number; y: number },
      pos1: { x: number; y: number }
    ) {
      var d1 = Math.abs(pos1.x - pos0.x);
      var d2 = Math.abs(pos1.y - pos0.y);
      return Math.abs(d1 - d2) + Math.SQRT2 * Math.min(d1, d2);
    },
  },
  cleanNode: function (node: GridNode) {
    node.f = 0;
    node.g = 0;
    node.gCard = 0;
    node.gDiag = 0;
    node.h = 0;
    node.hDiag = 0;
    node.visited = false;
    node.closed = false;
    node.parent = undefined;
    node.heapIndex = -1;
  },
};

/**
 * A graph memory structure
 *
 * @private
 * @param {Array} gridIn 2D array of input weights
 * @param {Object} [options] Options
 * @param {boolean} [options.diagonal] Specifies whether diagonal moves are allowed
 * @returns {void} Graph
 */
export class Graph {
  nodes: GridNode[] = [];
  diagonal: boolean;
  grid: GridNode[][] = [];
  dirtyNodes: GridNode[] = [];
  blockedEdges?: Map<GridNode, Set<GridNode>>;

  constructor(gridIn: number[][], options: { diagonal?: boolean } = {}) {
    this.diagonal = !!options.diagonal;
    for (var x = 0; x < gridIn.length; x++) {
      this.grid[x] = [];

      for (var y = 0, row = gridIn[x]; y < row.length; y++) {
        var node = new GridNode(x, y, row[y]);
        this.grid[x][y] = node;
        this.nodes.push(node);
      }
    }
    this.init();
  }

  init() {
    this.dirtyNodes = [];
    for (var i = 0; i < this.nodes.length; i++) {
      astar.cleanNode(this.nodes[i]);
    }
  }

  cleanDirty() {
    for (var i = 0; i < this.dirtyNodes.length; i++) {
      astar.cleanNode(this.dirtyNodes[i]);
    }
    this.dirtyNodes = [];
  }

  markDirty(node: GridNode) {
    this.dirtyNodes.push(node);
  }

  blockEdge(a: GridNode, b: GridNode) {
    if (!this.blockedEdges) {
      this.blockedEdges = new Map();
    }
    let fromA = this.blockedEdges.get(a);
    if (!fromA) {
      fromA = new Set();
      this.blockedEdges.set(a, fromA);
    }
    fromA.add(b);
    let fromB = this.blockedEdges.get(b);
    if (!fromB) {
      fromB = new Set();
      this.blockedEdges.set(b, fromB);
    }
    fromB.add(a);
  }

  isEdgeBlocked(from: GridNode, to: GridNode) {
    return this.blockedEdges?.get(from)?.has(to) ?? false;
  }

  neighbors(node: GridNode) {
    var ret: GridNode[] = [],
      x = node.x,
      y = node.y,
      grid = this.grid;

    var west = grid[x - 1] && grid[x - 1][y];
    var east = grid[x + 1] && grid[x + 1][y];
    var south = grid[x] && grid[x][y - 1];
    var north = grid[x] && grid[x][y + 1];

    // West
    if (west && !this.isEdgeBlocked(node, west)) {
      ret.push(west);
    }

    // East
    if (east && !this.isEdgeBlocked(node, east)) {
      ret.push(east);
    }

    // South
    if (south && !this.isEdgeBlocked(node, south)) {
      ret.push(south);
    }

    // North
    if (north && !this.isEdgeBlocked(node, north)) {
      ret.push(north);
    }

    if (this.diagonal) {
      // Southwest
      var sw = grid[x - 1] && grid[x - 1][y - 1];
      if (
        sw &&
        !(west && west.isWall() && south && south.isWall()) &&
        !this.isEdgeBlocked(node, sw)
      ) {
        ret.push(sw);
      }

      // Southeast
      var se = grid[x + 1] && grid[x + 1][y - 1];
      if (
        se &&
        !(east && east.isWall() && south && south.isWall()) &&
        !this.isEdgeBlocked(node, se)
      ) {
        ret.push(se);
      }

      // Northwest
      var nw = grid[x - 1] && grid[x - 1][y + 1];
      if (
        nw &&
        !(west && west.isWall() && north && north.isWall()) &&
        !this.isEdgeBlocked(node, nw)
      ) {
        ret.push(nw);
      }

      // Northeast
      var ne = grid[x + 1] && grid[x + 1][y + 1];
      if (
        ne &&
        !(east && east.isWall() && north && north.isWall()) &&
        !this.isEdgeBlocked(node, ne)
      ) {
        ret.push(ne);
      }
    }

    return ret;
  }

  toString() {
    var graphString = [],
      nodes = this.grid, // when using grid
      rowDebug,
      row,
      y,
      l;
    for (var x = 0, len = nodes.length; x < len; x++) {
      rowDebug = [];
      row = nodes[x];
      for (y = 0, l = row.length; y < l; y++) {
        rowDebug.push(row[y].weight);
      }
      graphString.push(rowDebug.join(" "));
    }
    return graphString.join("\n");
  }
}

export class GridNode {
  x: number;
  y: number;
  weight: number;

  visited: boolean = false;
  parent?: GridNode;
  h: number = 0;
  hDiag: number = 0;
  g: number = 0;
  gCard: number = 0;
  gDiag: number = 0;
  f: number = 0;
  closed: boolean = false;
  heapIndex: number = -1;

  constructor(x: number, y: number, weight: number) {
    this.x = x;
    this.y = y;
    this.weight = weight;
  }
  toString() {
    return "[" + this.x + " " + this.y + "]";
  }

  getCost(fromNeighbor: GridNode) {
    // Take diagonal weight into consideration.
    if (
      fromNeighbor &&
      fromNeighbor.x !== this.x &&
      fromNeighbor.y !== this.y
    ) {
      return this.weight * Math.SQRT2;
    }
    return this.weight;
  }

  isWall() {
    return this.weight === 0;
  }
}

class BinaryHeap<T extends { heapIndex: number; hDiag: number }> {
  content: T[] = [];
  scoreFunction: (o: T) => number;

  constructor(scoreFunction: (o: T) => number) {
    this.scoreFunction = scoreFunction;
  }

  isLess(a: T, b: T) {
    var scoreA = this.scoreFunction(a);
    var scoreB = this.scoreFunction(b);
    if (scoreA === scoreB) {
      return a.hDiag < b.hDiag;
    }
    return scoreA < scoreB;
  }

  push(element: T) {
    // Add the new element to the end of the array.
    element.heapIndex = this.content.length;
    this.content.push(element);

    // Allow it to sink down.
    this.sinkDown(element.heapIndex);
  }

  pop() {
    // Store the first element so we can return it later.
    var result = this.content[0];
    if (result) {
      result.heapIndex = -1;
    }
    // Get the element at the end of the array.
    var end = this.content.pop();
    // If there are any elements left, put the end element at the
    // start, and let it bubble up.
    if (this.content.length > 0) {
      this.content[0] = end!;
      end!.heapIndex = 0;
      this.bubbleUp(0);
    }
    return result;
  }

  remove(node: T) {
    var i = node.heapIndex;
    if (i < 0 || i >= this.content.length || this.content[i] !== node) {
      return;
    }

    // When it is found, the process seen in 'pop' is repeated
    // to fill up the hole.
    var end = this.content.pop()!;
    node.heapIndex = -1;

    if (i !== this.content.length) {
      this.content[i] = end;
      end.heapIndex = i;

      if (this.isLess(end, node)) {
        this.sinkDown(i);
      } else {
        this.bubbleUp(i);
      }
    }
  }

  size() {
    return this.content.length;
  }

  rescoreElement(node: T) {
    if (node.heapIndex >= 0) {
      this.sinkDown(node.heapIndex);
    }
  }

  sinkDown(n: number) {
    // Fetch the element that has to be sunk.
    var element = this.content[n];

    // When at 0, an element can not sink any further.
    while (n > 0) {
      // Compute the parent element's index, and fetch it.
      var parentN = ((n + 1) >> 1) - 1,
        parent = this.content[parentN];
      // Swap the elements if the parent is greater.
      if (this.isLess(element, parent)) {
        this.content[parentN] = element;
        element.heapIndex = parentN;
        this.content[n] = parent;
        parent.heapIndex = n;
        // Update 'n' to continue at the new position.
        n = parentN;
        // Found a parent that is less, no need to sink any further.
      } else {
        break;
      }
    }
  }

  bubbleUp(n: number) {
    // Look up the target element.
    var length = this.content.length,
      element = this.content[n];

    while (true) {
      // Compute the indices of the child elements.
      var child2N = (n + 1) << 1,
        child1N = child2N - 1;
      // This is used to store the new position of the element, if any.
      var swap: number | null = null;
      // If the first child exists (is inside the array)...
      if (child1N < length) {
        // Look it up and compare it against our element.
        var child1 = this.content[child1N];
        if (this.isLess(child1, element)) {
          swap = child1N;
        }
      }

      // Do the same checks for the other child.
      if (child2N < length) {
        var child2 = this.content[child2N];
        var best = swap === null ? element : this.content[swap];
        if (this.isLess(child2, best)) {
          swap = child2N;
        }
      }

      // If the element needs to be moved, swap it, and continue.
      if (swap !== null) {
        var swapped = this.content[swap];
        this.content[n] = swapped;
        swapped.heapIndex = n;
        this.content[swap] = element;
        element.heapIndex = swap;
        n = swap;
        // Otherwise, we are done.
      } else {
        break;
      }
    }
  }
}
