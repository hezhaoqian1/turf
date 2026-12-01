import { Node } from "./Node.js";
import { Edge } from "./Edge.js";
import { EdgeRing } from "./EdgeRing.js";
import { coordinatesEqual } from "./util.js";
import {
  FeatureCollection,
  LineString,
  MultiLineString,
  Feature,
} from "geojson";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateAndNormalizeCoord(coord: unknown): number[] {
  if (!Array.isArray(coord) || coord.length < 2) {
    throw new Error("Coordinates must be an array of at least two numbers");
  }
  const out = new Array<number>(coord.length);
  for (let i = 0; i < coord.length; i++) {
    if (!(i in coord)) {
      throw new Error("Coordinates must not contain empty slots");
    }
    const v = coord[i];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error("Coordinates must contain finite numbers");
    }
    out[i] = v === 0 ? 0 : v;
  }
  return out;
}

function validateGeometry(
  geometry: unknown,
  lines: unknown[][],
  visited: Set<Record<string, unknown>>
): void {
  const ancestors = new Set<Record<string, unknown>>();
  const stack: Array<{
    container: Record<string, unknown>;
    geometries: unknown[];
    index: number;
  }> = [];

  let current: unknown = geometry;
  let hasCurrent = true;

  while (hasCurrent || stack.length > 0) {
    if (!hasCurrent) {
      const frame = stack[stack.length - 1];
      if (frame.index >= frame.geometries.length) {
        stack.pop();
        ancestors.delete(frame.container);
        visited.add(frame.container);
        continue;
      }
      const i = frame.index++;
      if (!(i in frame.geometries)) {
        throw new Error(
          "Invalid GeometryCollection: geometries must not contain empty slots"
        );
      }
      current = frame.geometries[i];
    }
    hasCurrent = false;

    if (!isRecord(current)) {
      throw new Error(
        "Invalid input to Graph::fromGeoJson, Feature with geometry required"
      );
    }
    const type = current.type;
    if (type === "LineString") {
      if (!Array.isArray(current.coordinates)) {
        throw new Error("Invalid LineString: coordinates must be an array");
      }
      lines.push(current.coordinates);
      continue;
    }
    if (type === "MultiLineString") {
      const coords = current.coordinates;
      if (!Array.isArray(coords)) {
        throw new Error(
          "Invalid MultiLineString: coordinates must be an array"
        );
      }
      for (let i = 0; i < coords.length; i++) {
        if (!(i in coords) || !Array.isArray(coords[i])) {
          throw new Error(
            "Invalid MultiLineString: each line must be an array"
          );
        }
        lines.push(coords[i]);
      }
      continue;
    }
    if (type === "GeometryCollection") {
      if (ancestors.has(current)) {
        throw new Error(
          "Invalid GeometryCollection: circular reference detected"
        );
      }
      if (visited.has(current)) {
        continue;
      }
      const geometries = current.geometries;
      if (!Array.isArray(geometries)) {
        throw new Error(
          "Invalid GeometryCollection: geometries must be an array"
        );
      }
      ancestors.add(current);
      stack.push({ container: current, geometries, index: 0 });
      continue;
    }
    throw new Error(
      `Invalid input to Graph::fromGeoJson: must be a LineString, given ${String(type)}`
    );
  }
}

/**
 * Validates the geoJson.
 *
 * @param {GeoJSON} geoJson - input geoJson.
 * @throws {Error} if geoJson is invalid.
 */
function validateGeoJson(geoJson: unknown): unknown[][] {
  if (!isRecord(geoJson)) throw new Error("No geojson passed");

  const type = geoJson.type;
  if (
    type !== "FeatureCollection" &&
    type !== "GeometryCollection" &&
    type !== "MultiLineString" &&
    type !== "LineString" &&
    type !== "Feature"
  ) {
    throw new Error(
      `Invalid input type '${String(type)}'. Geojson must be FeatureCollection, GeometryCollection, LineString, MultiLineString or Feature`
    );
  }

  const lines: unknown[][] = [];
  const visited = new Set<Record<string, unknown>>();

  if (type === "FeatureCollection") {
    const features = geoJson.features;
    if (!Array.isArray(features)) {
      throw new Error("Invalid FeatureCollection: features must be an array");
    }
    for (let i = 0; i < features.length; i++) {
      if (!(i in features) || !isRecord(features[i])) {
        throw new Error(
          "Invalid input to Graph::fromGeoJson, Feature with geometry required"
        );
      }
      if (features[i].type !== "Feature") {
        throw new Error(
          "Invalid input to Graph::fromGeoJson, Feature with geometry required"
        );
      }
      validateGeometry(features[i].geometry, lines, visited);
    }
    return lines;
  }

  if (type === "Feature") {
    validateGeometry(geoJson.geometry, lines, visited);
    return lines;
  }

  validateGeometry(geoJson, lines, visited);
  return lines;
}

/**
 * Represents a planar graph of edges and nodes that can be used to compute a polygonization.
 *
 * Although, this class is inspired by GEOS's `geos::operation::polygonize::PolygonizeGraph`,
 * it isn't a rewrite. As regards algorithm, this class implements the same logic, but it
 * isn't a javascript transcription of the C++ source.
 *
 * This graph is directed (both directions are created)
 */
class Graph {
  private nodes: Map<number, Map<number, Node>> = new Map(); // Map<longitude, Map<latitude, Node>>
  private nodeId = 0; // the next node id to use
  private edges = new Map<Node, Map<Node, Edge>>(); // Map<from, Map<to, Edge>>

  /**
   * Creates a graph from a GeoJSON.
   *
   * @param {FeatureCollection<LineString>} geoJson - it must comply with the restrictions detailed in the index
   * @returns {Graph} - The newly created graph
   * @throws {Error} if geoJson is invalid.
   */
  static fromGeoJson(
    geoJson:
      | FeatureCollection<LineString | MultiLineString>
      | LineString
      | MultiLineString
      | Feature<LineString | MultiLineString>
  ) {
    const lines = validateGeoJson(geoJson);

    const graph = new Graph();
    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      // When a LineString is formed by many segments, split them
      const coords = lines[lineIdx];
      let prev: number[] | undefined;
      for (let i = 0; i < coords.length; i++) {
        if (!(i in coords)) {
          throw new Error("Coordinates must not contain empty slots");
        }
        const cur = validateAndNormalizeCoord(coords[i]);
        if (prev !== undefined && !coordinatesEqual(prev, cur)) {
          const start = graph.getNode(prev),
            end = graph.getNode(cur);

          graph.addEdge(start, end);
        }
        prev = cur;
      }
    }

    return graph;
  }

  /**
   * Creates or get a Node.
   *
   * @param {number[]} coordinates - Coordinates of the node
   * @returns {Node} - The created or stored node
   */
  getNode(coordinates: number[]) {
    const x = coordinates[0] === 0 ? 0 : coordinates[0];
    const y = coordinates[1] === 0 ? 0 : coordinates[1];
    const existing = this.nodes.get(x)?.get(y);

    if (existing == null) {
      const cloned = coordinates.map((v) => (v === 0 ? 0 : v));
      const node = new Node(this.nodeId++, cloned);
      let byLat = this.nodes.get(x);
      if (byLat == null) {
        byLat = new Map();
        this.nodes.set(x, byLat);
      }
      byLat.set(y, node);
      return node;
    }

    return existing;
  }

  /**
   * Adds an Edge and its symetricall.
   *
   * Edges are added symetrically, i.e.: we also add its symetric
   *
   * @param {Node} from - Node which starts the Edge
   * @param {Node} to - Node which ends the Edge
   */
  addEdge(from: Node, to: Node) {
    // Ignore zero-length self-loops
    if (from === to) {
      return;
    }
    // Note: Avoid creating duplicate Edges (#3045). This is done before the Edge constructor call, which modifies the Nodes that are passed in.
    if (this.edges.get(from)?.has(to)) {
      return;
    }

    const edge = new Edge(from, to),
      symetricEdge = edge.getSymetric();

    // add the forward edge
    let toMap = this.edges.get(from);
    if (toMap == null) {
      toMap = new Map();
      this.edges.set(from, toMap);
    }
    toMap.set(to, edge);

    // add the symmetric edge
    let symToMap = this.edges.get(to);
    if (symToMap == null) {
      symToMap = new Map();
      this.edges.set(to, symToMap);
    }
    symToMap.set(from, symetricEdge);
  }

  /**
   * Removes Dangle Nodes (nodes with grade 1).
   */
  deleteDangles() {
    const stack: Node[] = [];
    this._forEachNode((node) => {
      if (node.innerEdges.length <= 1) {
        stack.push(node);
      }
    });
    this._processDangleStack(stack);
  }

  /**
   * Check if node is dangle, if so, remove it.
   *
   * Removes dangling nodes iteratively to avoid call-stack overflow on long chains.
   *
   * @param {Node} node - Node to check if it's a dangle
   */
  _removeIfDangle(node: Node) {
    // As edges are directed and symetrical, we count only innerEdges
    if (node.innerEdges.length <= 1) {
      this._processDangleStack([node]);
    }
  }

  private _processDangleStack(stack: Node[]) {
    while (stack.length > 0) {
      const node = stack.pop()!;
      if (
        this.nodes.get(node.coordinates[0])?.get(node.coordinates[1]) !== node
      ) {
        continue;
      }
      if (node.innerEdges.length <= 1) {
        const neighbors = node.innerEdges.map((e) => e.from);
        this.removeNode(node);
        for (let i = 0; i < neighbors.length; i++) {
          const neighbor = neighbors[i];
          if (neighbor.innerEdges.length <= 1) {
            stack.push(neighbor);
          }
        }
      }
    }
  }

  /**
   * Delete cut-edges (bridge edges).
   *
   * The graph will be traversed, all the edges will be labeled according the ring
   * in which they are. (The label is a number incremented by 1). Edges with the same
   * label are cut-edges.
   */
  deleteCutEdges() {
    this._computeNextCWEdges();
    this._findLabeledEdgeRings();

    // Cut-edges (bridges) are edges where both edges have the same label
    const cutEdges: Edge[] = [];
    this._forEachEdge((edge) => {
      if (edge.label === edge.symetric!.label) {
        cutEdges.push(edge);
      }
    });
    for (let i = 0; i < cutEdges.length; i++) {
      const edge = cutEdges[i];
      this.removeEdge(edge.symetric!);
      this.removeEdge(edge);
    }
  }

  /**
   * Set the `next` property of each Edge.
   *
   * The graph will be transversed in a CW form, so, we set the next of the symetrical edge as the previous one.
   * OuterEdges are sorted CCW.
   *
   * @param {Node} [node] - If no node is passed, the function calls itself for every node in the Graph
   */
  _computeNextCWEdges(node?: Node) {
    if (node == null) {
      this._forEachNode((node) => this._computeNextCWEdges(node));
    } else {
      node.getOuterEdges().forEach((edge, i) => {
        node.getOuterEdge(
          (i === 0 ? node.getOuterEdges().length : i) - 1
        ).symetric!.next = edge;
      });
    }
  }

  /**
   * Computes the next edge pointers going CCW around the given node, for the given edgering label.
   *
   * This algorithm has the effect of converting maximal edgerings into minimal edgerings
   *
   * XXX: method literally transcribed from `geos::operation::polygonize::PolygonizeGraph::computeNextCCWEdges`,
   * could be written in a more javascript way.
   *
   * @param {Node} node - Node
   * @param {number} label - Ring's label
   */
  _computeNextCCWEdges(node: Node, label: number) {
    const edges = node.getOuterEdges();
    let firstOutDE, prevInDE;

    for (let i = edges.length - 1; i >= 0; --i) {
      let de = edges[i],
        sym = de.symetric,
        outDE,
        inDE;

      if (de.label === label) outDE = de;

      if (sym!.label === label) inDE = sym;

      if (!outDE && !inDE)
        // This edge is not in edgering
        continue;

      if (inDE) prevInDE = inDE;

      if (outDE) {
        if (prevInDE) {
          prevInDE.next = outDE;
          prevInDE = undefined;
        }

        if (!firstOutDE) firstOutDE = outDE;
      }
    }

    if (prevInDE) prevInDE.next = firstOutDE;
  }

  /**
   * Finds rings and labels edges according to which rings are.
   *
   * The label is a number which is increased for each ring.
   *
   * @returns {Edge[]} edges that start rings
   */
  _findLabeledEdgeRings() {
    const edgeRingStarts: Edge[] = [];
    let label = 0;
    this._forEachEdge((edge) => {
      if (edge.label! >= 0) return;

      edgeRingStarts.push(edge);

      let e = edge;
      do {
        e.label = label;
        e = e.next!;
      } while (!edge.isEqual(e));

      label++;
    });

    return edgeRingStarts;
  }

  /**
   * Computes the EdgeRings formed by the edges in this graph.
   *
   * @returns {EdgeRing[]} - A list of all the EdgeRings in the graph.
   */
  getEdgeRings() {
    this._computeNextCWEdges();

    // Clear labels
    this._forEachEdge((edge) => {
      edge.label = undefined;
    });

    this._findLabeledEdgeRings().forEach((edge) => {
      // convertMaximalToMinimalEdgeRings
      this._findIntersectionNodes(edge).forEach((node) => {
        this._computeNextCCWEdges(node, edge.label!);
      });
    });

    const edgeRingList: EdgeRing[] = [];

    // find all edgerings
    this._forEachEdge((edge) => {
      if (edge.ring) return;
      edgeRingList.push(this._findEdgeRing(edge));
    });

    return edgeRingList;
  }

  /**
   * Find all nodes in a Maxima EdgeRing which are self-intersection nodes.
   *
   * @param {Node} startEdge - Start Edge of the Ring
   * @returns {Node[]} - intersection nodes
   */
  _findIntersectionNodes(startEdge: Edge) {
    const intersectionNodes: Node[] = [];
    const seen = new Set<Node>();
    let edge = startEdge;
    do {
      if (!seen.has(edge.from)) {
        // getDegree
        let degree = 0;
        edge.from.getOuterEdges().forEach((e) => {
          if (e.label === startEdge.label) ++degree;
        });

        if (degree > 1) {
          seen.add(edge.from);
          intersectionNodes.push(edge.from);
        }
      }

      edge = edge.next!;
    } while (!startEdge.isEqual(edge));

    return intersectionNodes;
  }

  /**
   * Get the edge-ring which starts from the provided Edge.
   *
   * @param {Edge} startEdge - starting edge of the edge ring
   * @returns {EdgeRing} - EdgeRing which start Edge is the provided one.
   */
  _findEdgeRing(startEdge: Edge) {
    let edge = startEdge;
    const edgeRing = new EdgeRing();

    do {
      edgeRing.push(edge);
      edge.ring = edgeRing;
      edge = edge.next!;
    } while (!startEdge.isEqual(edge));

    return edgeRing;
  }

  /**
   * Removes a node from the Graph.
   *
   * It also removes edges asociated to that node
   * @param {Node} node - Node to be removed
   */
  removeNode(node: Node) {
    node.getOuterEdges().forEach((edge) => this.removeEdge(edge));
    node.innerEdges.forEach((edge) => this.removeEdge(edge));
    const byLat = this.nodes.get(node.coordinates[0]);
    if (byLat) {
      byLat.delete(node.coordinates[1]);
      if (byLat.size === 0) {
        this.nodes.delete(node.coordinates[0]);
      }
    }
  }

  /**
   * Remove edge from the graph and deletes the edge.
   *
   * @param {Edge} edge - Edge to be removed
   */
  removeEdge(edge: Edge) {
    const toMap = this.edges.get(edge.from);
    if (toMap) {
      toMap.delete(edge.to);
      if (toMap.size === 0) {
        this.edges.delete(edge.from);
      }
    }
    edge.deleteEdge();
  }

  _forEachNode(fn: (n: Node) => void) {
    for (const latMap of this.nodes.values()) {
      for (const node of latMap.values()) {
        fn(node);
      }
    }
  }

  _forEachEdge(fn: (e: Edge) => void) {
    for (const toMap of this.edges.values()) {
      for (const edge of toMap.values()) {
        fn(edge);
      }
    }
  }
}

export { Graph };
export default Graph;
