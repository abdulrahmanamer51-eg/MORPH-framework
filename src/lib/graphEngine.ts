import { CodeKnowledgeGraph, CodeSmell, AstNode, AstEdge, SupportedLanguage, RepoFileScanResult, RepoRefactoredFile } from '../types';
import { parseSourceCode, STUDY_COMPAT } from './astParser';

export interface GraphRagTriplet {
  subject: string;
  predicate: string;
  object: string;
  context: string;
  hop: number;
  filePath?: string;
}

export interface RepoKnowledgeGraphMetrics {
  totalNodes: number;
  classesCount: number;
  methodsCount: number;
  smellNodesCount: number;
  moduleNodesCount: number;
  totalEdges: number;
  affectsEdgesCount: number;
  callsEdgesCount: number;
  containsEdgesCount: number;
  inheritsEdgesCount: number;
  dependsOnEdgesCount: number;
  avgComplexity: number;
  maxComplexity: number;
  couplingBetweenObjects: number;
  circularLoopsCount: number;
  density: number;
}

export interface RepoKnowledgeGraphDelta {
  beforeMetrics: RepoKnowledgeGraphMetrics;
  afterMetrics: RepoKnowledgeGraphMetrics;
  smellsRemediatedCount: number;
  smellReductionPct: number;
  complexityReductionPct: number;
  cboReductionPct: number;
  circularLoopsUntangled: number;
  newModularNodesCount: number;
  summary: string;
}

/**
 * Builds a whole-repository knowledge graph across multiple files.
 * Handles both BEFORE code cleaning (with detected code smells and unoptimized complexity)
 * and AFTER code cleaning (with remediated smells, decomposed methods, and lower coupling).
 */
export function buildRepoKnowledgeGraphFromFiles(
  files: (
    | RepoFileScanResult
    | RepoRefactoredFile
    | {
        path: string;
        fileName: string;
        language: SupportedLanguage;
        lines?: number;
        code?: string;
        originalCode?: string;
        refactoredCode?: string;
        smells?: CodeSmell[];
        smellsFixed?: string[];
        status?: string;
        complexity?: number;
        debtMinutes?: number;
      }
  )[],
  isRefactored = false
): CodeKnowledgeGraph {
  const allNodes: AstNode[] = [];
  const allEdges: AstEdge[] = [];
  const nodeMap = new Map<string, AstNode>();
  const edgeSeen = new Set<string>();

  // Map to index classes and methods across files for cross-file dependency resolution
  const globalClassToFile = new Map<string, string>();
  const globalMethodToFile = new Map<string, string>();
  // method name -> first method node of that name per file (cross-file CALLS are resolved only if unambiguous)
  const methodIdsByName = new Map<string, Map<string, string>>();
  const pendingCalls: { source: string; name: string }[] = [];

  // 1. First Pass: Create Module/File Nodes and Parse Individual File ASTs
  files.forEach((file) => {
    const rawPath = file.path || file.fileName;
    const fileName = file.fileName || rawPath.split('/').pop() || rawPath;
    const language = (file.language as SupportedLanguage) || 'Python';
    
    // Choose appropriate code
    let code = '';
    if (isRefactored) {
      code = (file as RepoRefactoredFile).refactoredCode || (file as any).code || (file as any).originalCode || '';
    } else {
      code = (file as any).originalCode || (file as any).code || '';
    }

    const linesCount = file.lines || (code ? code.split('\n').length : 30);
    const fileModuleId = `mod::${rawPath}`;

    const effectiveComplexity = isRefactored
      ? (file as any).refactoredComplexity ?? (file as any).complexity
      : (file as any).originalComplexity ?? (file as any).complexity;

    // Add Module/File Node
    const moduleNode: AstNode = {
      id: fileModuleId,
      name: fileName,
      type: 'Module',
      lineStart: 1,
      lineEnd: linesCount,
      linesCount,
      filePath: rawPath,
      file: fileName,
      status: isRefactored ? 'REFACTORED' : 'ORIGINAL',
      complexity: effectiveComplexity,
    };
    nodeMap.set(fileModuleId, moduleNode);
    allNodes.push(moduleNode);

    // Without source code only the module node is added (no synthetic classes/methods).
    const parsed = code.trim() ? parseSourceCode(code, language) : null;
    if (parsed) {
      parsed.graph.nodes.forEach((n) => {
        const scopedId = `${rawPath}::${n.id}`;
        const scopedNode: AstNode = {
          ...n,
          id: scopedId,
          filePath: rawPath,
          file: fileName,
          status: isRefactored ? 'REFACTORED' : 'ORIGINAL',
        };

        nodeMap.set(scopedId, scopedNode);
        allNodes.push(scopedNode);

        if (n.type === 'Class') {
          globalClassToFile.set(n.name.toLowerCase(), fileModuleId);
          allEdges.push({
            source: fileModuleId,
            target: scopedId,
            relation: 'CONTAINS',
          });
        } else if (n.type === 'Function' || n.type === 'Method') {
          globalMethodToFile.set(n.name.toLowerCase(), fileModuleId);
          const perFile = methodIdsByName.get(n.name) ?? new Map<string, string>();
          if (!perFile.has(rawPath)) perFile.set(rawPath, scopedId);
          methodIdsByName.set(n.name, perFile);
          // If top-level function, attach to Module
          const isContained = parsed.graph.edges.some((e) => e.target === n.id && e.relation === 'CONTAINS');
          if (!isContained) {
            allEdges.push({
              source: fileModuleId,
              target: scopedId,
              relation: 'CONTAINS',
            });
          }
        }
      });

      // Internal edges
      parsed.graph.edges.forEach((e) => {
        const srcScoped = `${rawPath}::${e.source}`;
        if (e.relation === 'CALLS' && e.target.startsWith('call::')) {
          pendingCalls.push({ source: srcScoped, name: e.target.slice(6) });
          return;
        }
        const tgtScoped = `${rawPath}::${e.target}`;
        allEdges.push({
          source: srcScoped,
          target: tgtScoped,
          relation: e.relation,
        });
      });
    }

    // Attach Code Smells
    // BEFORE graph: the smells detected on the original code.
    // AFTER graph: the smells re-detected on the refactored code (never assumed fixed).
    const fileSmells: CodeSmell[] = isRefactored
      ? (file as any).remainingSmells ?? parsed?.smells ?? []
      : file.smells || parsed?.smells || [];

    fileSmells.forEach((smell, sIdx) => {
      {
        const smellNodeId = `smell::${rawPath}::${smell.id || sIdx}`;
        const smellNode: AstNode = {
          id: smellNodeId,
          name: smell.name,
          type: 'CodeSmell',
          lineStart: smell.lineStart || 1,
          lineEnd: smell.lineEnd || 10,
          severity: smell.severity,
          debtMinutes: smell.metrics?.debtMinutes || 20,
          filePath: rawPath,
          file: fileName,
          status: 'ORIGINAL',
        };
        nodeMap.set(smellNodeId, smellNode);
        allNodes.push(smellNode);

        // Find target node in the same file to link AFFECTS
        let targetId = `${rawPath}::${smell.affectedNode}`;
        if (!nodeMap.has(targetId)) {
          // Look for any method or class with that name in this file
          const match = allNodes.find((n) => n.filePath === rawPath && n.name === smell.affectedNode);
          if (match) {
            targetId = match.id;
          } else {
            // Link to the module node if no exact method found
            targetId = fileModuleId;
          }
        }

        allEdges.push({
          source: smellNodeId,
          target: targetId,
          relation: 'AFFECTS',
        });
      }
    });
  });

  // Cross-file calls "ClassName.method": the method of that name in the file that declares ClassName.
  pendingCalls.forEach(({ source, name }) => {
    const [cls, method] = name.split('.');
    const file = globalClassToFile.get((cls || '').toLowerCase())?.replace(/^mod::/, '');
    const target = file ? methodIdsByName.get(method)?.get(file) : undefined;
    if (target) allEdges.push({ source, target, relation: 'CALLS' });
  });

  // 2. Second Pass: Cross-File Dependencies (Imports, Inheritance, Cross-Calls)
  files.forEach((file) => {
    const rawPath = file.path || file.fileName;
    const fileModuleId = `mod::${rawPath}`;
    let code = '';
    if (isRefactored) {
      code = (file as RepoRefactoredFile).refactoredCode || (file as any).code || (file as any).originalCode || '';
    } else {
      code = (file as any).originalCode || (file as any).code || '';
    }

    if (code) {
      // Look for imports or references to other files
      files.forEach((otherFile) => {
        if (otherFile.path !== file.path) {
          const otherBaseName = (otherFile.fileName || '').replace(/\.[^/.]+$/, '').toLowerCase();
          const otherModuleId = `mod::${otherFile.path || otherFile.fileName}`;

          if (otherBaseName && code.toLowerCase().includes(otherBaseName)) {
            allEdges.push({
              source: fileModuleId,
              target: otherModuleId,
              relation: 'DEPENDS_ON',
            });
          }
        }
      });
    }
  });

  // 3. Deduplicate and normalize edges
  const validNodeIds = new Set(nodeMap.keys());
  const finalEdges: AstEdge[] = [];

  allEdges.forEach((e) => {
    if (validNodeIds.has(e.source) && validNodeIds.has(e.target) && e.source !== e.target) {
      const key = `${e.source}-->${e.target}::${e.relation}`;
      if (!edgeSeen.has(key)) {
        edgeSeen.add(key);
        finalEdges.push(e);
      }
    }
  });

  return {
    nodes: Array.from(nodeMap.values()),
    edges: finalEdges,
  };
}

/**
 * Computes deep topological and empirical quality metrics for a repository knowledge graph
 */
export function computeKnowledgeGraphMetrics(graph: CodeKnowledgeGraph): RepoKnowledgeGraphMetrics {
  const totalNodes = graph.nodes.length;
  const classesCount = graph.nodes.filter((n) => n.type === 'Class').length;
  const methodsCount = graph.nodes.filter((n) => n.type === 'Method' || n.type === 'Function').length;
  const smellNodesCount = graph.nodes.filter((n) => n.type === 'CodeSmell' || n.type === 'SonarQubeRule').length;
  const moduleNodesCount = graph.nodes.filter((n) => n.type === 'Module' || n.type === 'File').length;

  const totalEdges = graph.edges.length;
  const affectsEdgesCount = graph.edges.filter((e) => e.relation === 'AFFECTS').length;
  const callsEdgesCount = graph.edges.filter((e) => e.relation === 'CALLS').length;
  const containsEdgesCount = graph.edges.filter((e) => e.relation === 'CONTAINS').length;
  const inheritsEdgesCount = graph.edges.filter((e) => e.relation === 'INHERITS').length;
  const dependsOnEdgesCount = graph.edges.filter((e) => e.relation === 'DEPENDS_ON').length;

  const complexities = graph.nodes
    .filter((n) => n.type === 'Method' || n.type === 'Function' || n.type === 'Class')
    .map((n) => n.complexity || 1);

  const avgComplexity =
    complexities.length > 0 ? Number((complexities.reduce((a, b) => a + b, 0) / complexities.length).toFixed(1)) : 1;
  const maxComplexity = complexities.length > 0 ? Math.max(...complexities) : 1;

  // Coupling Between Objects (CBO): average outward and inward non-contains edges per class/module
  const classOrModuleNodes = graph.nodes.filter((n) => n.type === 'Class' || n.type === 'Module');
  let totalCouplings = 0;
  classOrModuleNodes.forEach((node) => {
    const coupledEdges = graph.edges.filter(
      (e) => (e.source === node.id || e.target === node.id) && e.relation !== 'CONTAINS'
    );
    totalCouplings += coupledEdges.length;
  });
  const couplingBetweenObjects =
    classOrModuleNodes.length > 0 ? Number((totalCouplings / classOrModuleNodes.length).toFixed(2)) : 0;

  // Circular loop detection (cycles in CALLS / DEPENDS_ON)
  const adjacency = new Map<string, string[]>();
  graph.edges.forEach((e) => {
    if (e.relation === 'CALLS' || e.relation === 'DEPENDS_ON') {
      const list = adjacency.get(e.source) || [];
      list.push(e.target);
      adjacency.set(e.source, list);
    }
  });

  let circularLoopsCount = 0;
  const visited = new Set<string>();
  const recStack = new Set<string>();

  function dfsCycle(node: string) {
    visited.add(node);
    recStack.add(node);
    const neighbors = adjacency.get(node) || [];
    for (const neighbor of neighbors) {
      if (!visited.has(neighbor)) {
        dfsCycle(neighbor);
      } else if (recStack.has(neighbor)) {
        circularLoopsCount++;
      }
    }
    recStack.delete(node);
  }

  for (const node of adjacency.keys()) {
    if (!visited.has(node)) {
      dfsCycle(node);
    }
  }

  const possibleEdges = totalNodes > 1 ? totalNodes * (totalNodes - 1) : 1;
  const density = Number((totalEdges / possibleEdges).toFixed(4));

  return {
    totalNodes,
    classesCount,
    methodsCount,
    smellNodesCount,
    moduleNodesCount,
    totalEdges,
    affectsEdgesCount,
    callsEdgesCount,
    containsEdgesCount,
    inheritsEdgesCount,
    dependsOnEdgesCount,
    avgComplexity,
    maxComplexity,
    couplingBetweenObjects,
    circularLoopsCount,
    density,
  };
}

/**
 * Computes comparative delta between BEFORE and AFTER repository knowledge graphs
 */
export function compareRepoKnowledgeGraphs(
  beforeGraph: CodeKnowledgeGraph,
  afterGraph: CodeKnowledgeGraph
): RepoKnowledgeGraphDelta {
  const beforeMetrics = computeKnowledgeGraphMetrics(beforeGraph);
  const afterMetrics = computeKnowledgeGraphMetrics(afterGraph);

  const smellsRemediatedCount = Math.max(0, beforeMetrics.smellNodesCount - afterMetrics.smellNodesCount);
  const smellReductionPct =
    beforeMetrics.smellNodesCount > 0
      ? Math.round((smellsRemediatedCount / beforeMetrics.smellNodesCount) * 100)
      : 100;

  const complexityReductionPct =
    beforeMetrics.avgComplexity > 0
      ? Math.round(((beforeMetrics.avgComplexity - afterMetrics.avgComplexity) / beforeMetrics.avgComplexity) * 100)
      : 0;

  const cboReductionPct =
    beforeMetrics.couplingBetweenObjects > 0
      ? Math.round(
          ((beforeMetrics.couplingBetweenObjects - afterMetrics.couplingBetweenObjects) /
            beforeMetrics.couplingBetweenObjects) *
            100
        )
      : 0;

  const circularLoopsUntangled = Math.max(0, beforeMetrics.circularLoopsCount - afterMetrics.circularLoopsCount);
  const newModularNodesCount = Math.max(0, afterMetrics.methodsCount - beforeMetrics.methodsCount);

  const summary = `Knowledge graph delta (measured by re-parsing the refactored code): smell nodes ${beforeMetrics.smellNodesCount} -> ${afterMetrics.smellNodesCount} (${smellReductionPct}% reduction), average branch complexity ${beforeMetrics.avgComplexity} -> ${afterMetrics.avgComplexity} (${complexityReductionPct}%), method/function count change +${newModularNodesCount}, detected cycles ${beforeMetrics.circularLoopsCount} -> ${afterMetrics.circularLoopsCount}.`;

  return {
    beforeMetrics,
    afterMetrics,
    smellsRemediatedCount,
    smellReductionPct,
    complexityReductionPct,
    cboReductionPct,
    circularLoopsUntangled,
    newModularNodesCount,
    summary,
  };
}

/**
 * Extracts all semantic triplets from any repository knowledge graph
 */
export function extractTripletsFromGraph(graph: CodeKnowledgeGraph): GraphRagTriplet[] {
  const triplets: GraphRagTriplet[] = [];
  const nodeNameMap = new Map<string, AstNode>();
  graph.nodes.forEach((n) => nodeNameMap.set(n.id, n));

  graph.edges.forEach((edge) => {
    const srcNode = nodeNameMap.get(edge.source);
    const tgtNode = nodeNameMap.get(edge.target);

    const srcName = srcNode ? srcNode.name : edge.source;
    const tgtName = tgtNode ? tgtNode.name : edge.target;

    let context = '';
    let hop = 1;

    if (edge.relation === 'AFFECTS') {
      context = `Code Smell or Quality Rule directly violates ${tgtNode?.type || 'node'} '${tgtName}'`;
      hop = 1;
    } else if (edge.relation === 'CONTAINS') {
      context = `Structural encapsulation: '${srcName}' encapsulates '${tgtName}'`;
      hop = 1;
    } else if (edge.relation === 'CALLS') {
      context = `Invocation blast radius: '${srcName}' calls dependency '${tgtName}'`;
      hop = 2;
    } else if (edge.relation === 'INHERITS') {
      context = `Inheritance hierarchy: '${srcName}' inherits polymorphism from '${tgtName}'`;
      hop = 2;
    } else if (edge.relation === 'DEPENDS_ON') {
      context = `Inter-module coupling: module '${srcName}' imports module '${tgtName}'`;
      hop = 3;
    }

    triplets.push({
      subject: srcName,
      predicate: edge.relation,
      object: tgtName,
      context,
      hop,
      filePath: srcNode?.filePath || tgtNode?.filePath,
    });
  });

  return triplets;
}

export function performGraphRagRetrieval(
  graph: CodeKnowledgeGraph,
  smells: CodeSmell[]
): { contextStrings: string[]; triplets: GraphRagTriplet[] } {
  const contextStrings: string[] = [];
  const triplets: GraphRagTriplet[] = [];

  smells.forEach((smell) => {
    // 1. Hop 1: Direct Affects
    const affectedNode = graph.nodes.find((n) => n.name === smell.affectedNode);
    let hop1Text = `[Graph RAG Hop 1] '${smell.name}' (${smell.severity} severity) detected at lines ${smell.lineStart}-${smell.lineEnd}. It AFFECTS ${smell.nodeType} '${smell.affectedNode}'`;

    if (affectedNode) {
      if (affectedNode.type === 'Method' || affectedNode.type === 'Function') {
        hop1Text += ` (Lines: ${affectedNode.linesCount || 0}, Params: ${affectedNode.paramCount || 0}, Cyclomatic Complexity: ${affectedNode.complexity || 1})`;
      } else if (affectedNode.type === 'Class') {
        hop1Text += ` (Encapsulated Methods: ${affectedNode.methodsCount || 0})`;
      }
    }
    hop1Text += `. Rule/Description: ${smell.description}`;
    contextStrings.push(hop1Text);

    triplets.push({
      subject: smell.name,
      predicate: 'AFFECTS',
      object: smell.affectedNode,
      context: smell.description,
      hop: 1,
    });

    // 2. Hop 2: Call hierarchy & dependencies
    if (affectedNode) {
      // Find downstream calls
      // Edges store node ids (older graphs: names), so match both and print names.
      const isNode = (v: string) => (STUDY_COMPAT ? v === affectedNode.name : v === affectedNode.id || v === affectedNode.name);
      const nameOf = (v: string) => graph.nodes.find((n) => n.id === v)?.name ?? v;
      const callsEdges = graph.edges.filter((e) => isNode(e.source) && e.relation === 'CALLS').map((e) => ({ ...e, target: nameOf(e.target) }));
      const inheritsEdges = graph.edges.filter((e) => isNode(e.source) && e.relation === 'INHERITS').map((e) => ({ ...e, target: nameOf(e.target) }));
      const callersEdges = graph.edges.filter((e) => isNode(e.target) && (e.relation === 'CALLS' || e.relation === 'CONTAINS')).map((e) => ({ ...e, source: nameOf(e.source) }));

      if (callsEdges.length > 0) {
        const callees = callsEdges.map((e) => e.target).join(', ');
        const hop2Text = `[Graph RAG Hop 2 - Downstream] Architectural Blast Radius: '${affectedNode.name}' invokes internal dependencies: [${callees}]. Refactoring must preserve parameter signatures or provide backward-compatible adapters.`;
        contextStrings.push(hop2Text);

        callsEdges.forEach((e) => {
          triplets.push({
            subject: affectedNode.name,
            predicate: 'CALLS',
            object: e.target,
            context: 'Downstream invocation dependency',
            hop: 2,
          });
        });
      }

      if (inheritsEdges.length > 0) {
        const parents = inheritsEdges.map((e) => e.target).join(', ');
        const hop2InheritText = `[Graph RAG Hop 2 - Hierarchy] Inheritance Constraint: '${affectedNode.name}' extends [${parents}]. Class extraction must respect polymorphic boundaries.`;
        contextStrings.push(hop2InheritText);

        inheritsEdges.forEach((e) => {
          triplets.push({
            subject: affectedNode.name,
            predicate: 'INHERITS',
            object: e.target,
            context: 'Class inheritance relationship',
            hop: 2,
          });
        });
      }

      if (callersEdges.length > 0) {
        const callers = callersEdges.map((e) => e.source).join(', ');
        const hop3CallerText = `[Graph RAG Hop 3 - Blast Radius] Upstream Impact: '${affectedNode.name}' is referenced or contained by [${callers}]. Breaking changes will propagate upstream.`;
        contextStrings.push(hop3CallerText);

        callersEdges.forEach((e) => {
          triplets.push({
            subject: e.source,
            predicate: e.relation,
            object: affectedNode.name,
            context: 'Upstream caller reference',
            hop: 3,
          });
        });
      }
    }
  });

  if (contextStrings.length === 0) {
    contextStrings.push("No architectural code smells or high-risk couplings identified in the Knowledge Graph. Code is clean!");
  }

  return { contextStrings, triplets };
}
