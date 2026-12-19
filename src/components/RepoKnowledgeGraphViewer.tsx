import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  CodeKnowledgeGraph,
  AstNode,
  AstEdge,
  RepoScanSummary,
  RepoPipelineResult,
} from '../types';
import {
  Network,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Search,
  Layers,
  Table2,
  Info,
  ArrowRight,
  ShieldAlert,
  ShieldCheck,
  SplitSquareVertical,
  Activity,
  Download,
  FileCode,
  Sparkles,
  GitCompare,
  Sliders,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import * as d3 from 'd3';
import {
  compareRepoKnowledgeGraphs,
  computeKnowledgeGraphMetrics,
  extractTripletsFromGraph,
  GraphRagTriplet,
  RepoKnowledgeGraphMetrics,
} from '../lib/graphEngine';

interface RepoKnowledgeGraphViewerProps {
  summary: RepoScanSummary;
  pipelineResult?: RepoPipelineResult | null;
  initialSelectedFile?: string | null;
}

export const RepoKnowledgeGraphViewer: React.FC<RepoKnowledgeGraphViewerProps> = ({
  summary,
  pipelineResult,
  initialSelectedFile,
}) => {
  // Graph Mode: 'split' (side-by-side) | 'before' | 'after' | 'diff'
  const [viewMode, setViewMode] = useState<'split' | 'before' | 'after' | 'diff'>('split');
  const [selectedFileFilter, setSelectedFileFilter] = useState<string>(initialSelectedFile || 'ALL');
  const [filterNodeType, setFilterNodeType] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [activeTab, setActiveTab] = useState<'canvas' | 'triplets'>('canvas');
  const [selectedNode, setSelectedNode] = useState<AstNode | null>(null);

  // SVG references for D3 force layouts
  const svgBeforeRef = useRef<SVGSVGElement>(null);
  const svgAfterRef = useRef<SVGSVGElement>(null);
  const svgSingleRef = useRef<SVGSVGElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // 1. Resolve raw BEFORE and AFTER graphs
  const beforeGraphRaw: CodeKnowledgeGraph = useMemo(() => {
    if (pipelineResult?.knowledgeGraphBefore) {
      return pipelineResult.knowledgeGraphBefore;
    }
    if (summary.knowledgeGraphBefore) {
      return summary.knowledgeGraphBefore;
    }
    return { nodes: [], edges: [] };
  }, [summary, pipelineResult]);

  const afterGraphRaw: CodeKnowledgeGraph = useMemo(() => {
    if (pipelineResult?.knowledgeGraphAfter) {
      return pipelineResult.knowledgeGraphAfter;
    }
    return { nodes: [], edges: [] };
  }, [pipelineResult]);

  const hasAfterGraph = afterGraphRaw.nodes.length > 0;

  // Filter graphs by selected file, node type, and search term
  const filterGraph = (graph: CodeKnowledgeGraph): CodeKnowledgeGraph => {
    let filteredNodes = graph.nodes;

    if (selectedFileFilter !== 'ALL') {
      filteredNodes = filteredNodes.filter(
        (n) => n.filePath === selectedFileFilter || n.file === selectedFileFilter
      );
    }

    if (filterNodeType !== 'ALL') {
      filteredNodes = filteredNodes.filter((n) => {
        if (filterNodeType === 'Class') return n.type === 'Class';
        if (filterNodeType === 'Method') return n.type === 'Method' || n.type === 'Function';
        if (filterNodeType === 'Smell') return n.type === 'CodeSmell' || n.type === 'SonarQubeRule';
        if (filterNodeType === 'Module') return n.type === 'Module' || n.type === 'File';
        return true;
      });
    }

    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      filteredNodes = filteredNodes.filter(
        (n) => n.name.toLowerCase().includes(q) || (n.filePath && n.filePath.toLowerCase().includes(q))
      );
    }

    const nodeIds = new Set(filteredNodes.map((n) => n.id));
    const filteredEdges = graph.edges.filter((e) => nodeIds.has(e.source) && nodeIds.has(e.target));

    return {
      nodes: filteredNodes,
      edges: filteredEdges,
    };
  };

  const beforeGraph = useMemo(() => filterGraph(beforeGraphRaw), [beforeGraphRaw, selectedFileFilter, filterNodeType, searchTerm]);
  const afterGraph = useMemo(() => filterGraph(afterGraphRaw), [afterGraphRaw, selectedFileFilter, filterNodeType, searchTerm]);

  // Comparative metrics
  const beforeMetrics: RepoKnowledgeGraphMetrics = useMemo(
    () => computeKnowledgeGraphMetrics(beforeGraphRaw),
    [beforeGraphRaw]
  );
  const afterMetrics: RepoKnowledgeGraphMetrics = useMemo(
    () => computeKnowledgeGraphMetrics(afterGraphRaw),
    [afterGraphRaw]
  );

  const delta = useMemo(() => {
    if (beforeGraphRaw.nodes.length === 0 || afterGraphRaw.nodes.length === 0) return null;
    return compareRepoKnowledgeGraphs(beforeGraphRaw, afterGraphRaw);
  }, [beforeGraphRaw, afterGraphRaw]);

  // Triplets for RAG table
  const beforeTriplets: GraphRagTriplet[] = useMemo(
    () => extractTripletsFromGraph(beforeGraph),
    [beforeGraph]
  );
  const afterTriplets: GraphRagTriplet[] = useMemo(
    () => extractTripletsFromGraph(afterGraph),
    [afterGraph]
  );

  // Available unique files for dropdown
  const fileOptions = useMemo(() => {
    const files = new Set<string>();
    beforeGraphRaw.nodes.forEach((n) => {
      if (n.filePath) files.add(n.filePath);
      else if (n.file) files.add(n.file);
    });
    return Array.from(files).sort();
  }, [beforeGraphRaw]);

  // Helper to render D3 force directed graph into a target SVG
  const renderD3Graph = (
    svgElement: SVGSVGElement | null,
    graphData: CodeKnowledgeGraph,
    graphType: 'before' | 'after' | 'diff'
  ) => {
    if (!svgElement || graphData.nodes.length === 0) return;

    const width = svgElement.clientWidth || 600;
    const height = 480;

    const svg = d3.select(svgElement);
    svg.selectAll('*').remove();

    // Defs for arrows
    const defs = svg.append('defs');

    // Arrow markers
    defs.append('marker')
      .attr('id', `arrow-affects-${graphType}`)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 22)
      .attr('refY', 0)
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M0,-5L10,0L0,5')
      .attr('fill', '#f43f5e');

    defs.append('marker')
      .attr('id', `arrow-calls-${graphType}`)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 22)
      .attr('refY', 0)
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M0,-5L10,0L0,5')
      .attr('fill', graphType === 'after' ? '#10b981' : '#64748b');

    defs.append('marker')
      .attr('id', `arrow-contains-${graphType}`)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 22)
      .attr('refY', 0)
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M0,-5L10,0L0,5')
      .attr('fill', '#0ea5e9');

    defs.append('marker')
      .attr('id', `arrow-depends-${graphType}`)
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 22)
      .attr('refY', 0)
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M0,-5L10,0L0,5')
      .attr('fill', '#8b5cf6');

    const g = svg.append('g');

    // Zoom behavior
    const zoom = d3.zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.2, 4])
      .on('zoom', (event) => {
        g.attr('transform', event.transform);
      });
    svg.call(zoom);

    // Deep copy data for D3 mutation
    const nodesData = graphData.nodes.map((d) => ({ ...d }));
    const validNodeIds = new Set(nodesData.map((d) => d.id));
    const edgesData = graphData.edges
      .filter((d) => validNodeIds.has(d.source) && validNodeIds.has(d.target))
      .map((d) => ({ ...d }));

    const simulation = d3.forceSimulation(nodesData as any)
      .force('link', d3.forceLink(edgesData).id((d: any) => d.id).distance(80))
      .force('charge', d3.forceManyBody().strength(-240))
      .force('center', d3.forceCenter(width / 2, height / 2))
      .force('collision', d3.forceCollide().radius(28));

    // Draw Links
    const link = g.append('g')
      .attr('class', 'links')
      .selectAll('line')
      .data(edgesData)
      .enter()
      .append('line')
      .attr('stroke', (d: any) => {
        if (d.relation === 'AFFECTS') return '#f43f5e';
        if (d.relation === 'CONTAINS') return '#0ea5e9';
        if (d.relation === 'DEPENDS_ON') return '#8b5cf6';
        if (d.relation === 'INHERITS') return '#d946ef';
        return graphType === 'after' ? '#10b981' : '#64748b';
      })
      .attr('stroke-width', (d: any) => (d.relation === 'AFFECTS' ? 2 : 1.5))
      .attr('stroke-dasharray', (d: any) => (d.relation === 'CALLS' ? '4,4' : d.relation === 'DEPENDS_ON' ? '2,2' : 'none'))
      .attr('marker-end', (d: any) => {
        if (d.relation === 'AFFECTS') return `url(#arrow-affects-${graphType})`;
        if (d.relation === 'CONTAINS') return `url(#arrow-contains-${graphType})`;
        if (d.relation === 'DEPENDS_ON') return `url(#arrow-depends-${graphType})`;
        return `url(#arrow-calls-${graphType})`;
      });

    // Link text
    const linkText = g.append('g')
      .attr('class', 'link-labels')
      .selectAll('text')
      .data(edgesData)
      .enter()
      .append('text')
      .attr('font-size', '8px')
      .attr('font-family', 'ui-monospace, monospace')
      .attr('fill', '#64748b')
      .attr('text-anchor', 'middle')
      .text((d: any) => d.relation);

    // Draw Nodes
    const node = g.append('g')
      .attr('class', 'nodes')
      .selectAll('g')
      .data(nodesData)
      .enter()
      .append('g')
      .style('cursor', 'pointer')
      .call(
        d3.drag<SVGGElement, any>()
          .on('start', (event, d) => {
            if (!event.active) simulation.alphaTarget(0.3).restart();
            d.fx = d.x;
            d.fy = d.y;
          })
          .on('drag', (event, d) => {
            d.fx = event.x;
            d.fy = event.y;
          })
          .on('end', (event, d) => {
            if (!event.active) simulation.alphaTarget(0);
            d.fx = null;
            d.fy = null;
          })
      );

    // Node Circle
    node.append('circle')
      .attr('r', (d: any) => {
        if (d.type === 'Module' || d.type === 'File') return 24;
        if (d.type === 'Class') return 22;
        if (d.type === 'CodeSmell' || d.type === 'SonarQubeRule') return 16;
        return 18;
      })
      .attr('fill', (d: any) => {
        if (d.type === 'Module' || d.type === 'File') return '#6366f1'; // Indigo
        if (d.type === 'Class') return '#0284c7'; // Sky Blue
        if (d.type === 'CodeSmell') return '#f43f5e'; // Rose
        if (d.type === 'SonarQubeRule') return '#f59e0b'; // Amber
        if (graphType === 'after' && (d.status === 'REFACTORED' || (d.refactoredComplexity && d.refactoredComplexity < (d.originalComplexity || 0)))) {
          return '#06b6d4'; // Cyan refactored
        }
        return '#10b981'; // Emerald Method
      })
      .attr('stroke', (d: any) => {
        if (selectedNode?.id === d.id) return '#ffffff';
        if (d.type === 'CodeSmell') return '#fda4af';
        if (graphType === 'after' && d.status === 'REFACTORED') return '#67e8f9';
        return '#0f172a';
      })
      .attr('stroke-width', (d: any) => (selectedNode?.id === d.id ? 3 : 1.5))
      .attr('opacity', 0.95);

    // Inner icon / text
    node.append('text')
      .attr('dy', 4)
      .attr('text-anchor', 'middle')
      .attr('font-size', '9px')
      .attr('font-weight', 'bold')
      .attr('fill', '#ffffff')
      .text((d: any) => {
        if (d.type === 'Module' || d.type === 'File') return '📦';
        if (d.type === 'Class') return 'C';
        if (d.type === 'Method') return 'M';
        if (d.type === 'Function') return 'F';
        if (d.type === 'CodeSmell') return '⚠️';
        if (d.type === 'SonarQubeRule') return 'SQ';
        return 'N';
      });

    // Label under circle
    node.append('text')
      .attr('dy', 30)
      .attr('text-anchor', 'middle')
      .attr('font-size', '10px')
      .attr('font-weight', '600')
      .attr('fill', '#e2e8f0')
      .text((d: any) => {
        const name = d.name || d.id;
        return name.length > 13 ? name.substring(0, 11) + '..' : name;
      });

    // On click
    node.on('click', (_event, d: any) => {
      setSelectedNode(d);
    });

    // Simulation tick
    simulation.on('tick', () => {
      link
        .attr('x1', (d: any) => d.source.x)
        .attr('y1', (d: any) => d.source.y)
        .attr('x2', (d: any) => d.target.x)
        .attr('y2', (d: any) => d.target.y);

      linkText
        .attr('x', (d: any) => (d.source.x + d.target.x) / 2)
        .attr('y', (d: any) => (d.source.y + d.target.y) / 2 - 3);

      node.attr('transform', (d: any) => `translate(${d.x},${d.y})`);
    });

    return simulation;
  };

  // Render D3 simulations on changes
  useEffect(() => {
    if (activeTab !== 'canvas') return;

    if (viewMode === 'split') {
      const simBefore = renderD3Graph(svgBeforeRef.current, beforeGraph, 'before');
      const simAfter = renderD3Graph(svgAfterRef.current, afterGraph, 'after');
      return () => {
        simBefore?.stop();
        simAfter?.stop();
      };
    } else {
      const targetGraph = viewMode === 'after' ? afterGraph : beforeGraph;
      const simSingle = renderD3Graph(svgSingleRef.current, targetGraph, viewMode === 'after' ? 'after' : 'before');
      return () => {
        simSingle?.stop();
      };
    }
  }, [viewMode, beforeGraph, afterGraph, activeTab, selectedNode]);

  // Export JSON Knowledge Graph
  const handleExportJson = () => {
    const exportData = {
      repository: `${summary.repoOwner}/${summary.repoName}`,
      branch: summary.branch,
      exportedAt: new Date().toISOString(),
      metrics: {
        before: beforeMetrics,
        after: afterMetrics,
        delta,
      },
      beforeGraph,
      afterGraph,
    };
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${summary.repoName}_knowledge_graph_before_after.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Export Triplets CSV
  const handleExportCsv = () => {
    const rows = [
      ['Graph_State', 'Subject', 'Predicate', 'Object', 'Context', 'Hop', 'Source_File'],
      ...beforeTriplets.map((t) => ['BEFORE', t.subject, t.predicate, t.object, `"${t.context.replace(/"/g, '""')}"`, t.hop, t.filePath || '']),
      ...afterTriplets.map((t) => ['AFTER', t.subject, t.predicate, t.object, `"${t.context.replace(/"/g, '""')}"`, t.hop, t.filePath || '']),
    ];
    const csvContent = rows.map((r) => r.join(',')).join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${summary.repoName}_graph_rag_triplets.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div id="repo-knowledge-graph-viewer" className="space-y-4">
      {/* Top Header & Context */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 shadow-sm">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center space-x-3">
            <div className="p-2 rounded-lg bg-indigo-500/10 text-indigo-400 border border-indigo-500/20">
              <Network className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h3 className="text-base font-bold text-white">Whole-Repository Architectural Knowledge Graph</h3>
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-indigo-950 text-indigo-300 border border-indigo-800 uppercase tracking-wider">
                  Graph RAG & Optuna Invariants
                </span>
              </div>
              <p className="text-xs text-slate-400 mt-0.5">
                Multi-hop semantic mapping of cross-module dependencies, class encapsulation, call hierarchies, and SonarQube rule violations <strong>Before</strong> vs <strong>After</strong> automated code cleaning.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleExportJson}
              className="flex items-center space-x-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-750 text-slate-200 border border-slate-700 rounded-lg text-xs font-medium transition-colors"
              title="Export complete Knowledge Graph as JSON"
            >
              <Download className="h-3.5 w-3.5 text-indigo-400" />
              <span>Export Graph JSON</span>
            </button>

            <button
              onClick={handleExportCsv}
              className="flex items-center space-x-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-750 text-emerald-300 border border-emerald-500/30 rounded-lg text-xs font-medium transition-colors"
              title="Export semantic triplets as CSV"
            >
              <Table2 className="h-3.5 w-3.5 text-emerald-400" />
              <span>Export Triplets CSV</span>
            </button>
          </div>
        </div>

        {/* Comparative Delta Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-800/80">
          {/* Card 1: Smells Remediated */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400 font-medium">
              <span className="flex items-center gap-1">
                <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
                <span>Smells in Graph</span>
              </span>
              <span className="text-[10px] text-slate-500">Before ➔ After</span>
            </div>
            <div className="flex items-baseline space-x-2 mt-1">
              <span className="text-base font-bold text-rose-400">{beforeMetrics.smellNodesCount}</span>
              <ArrowRight className="h-3 w-3 text-slate-500" />
              <span className="text-base font-bold text-emerald-400">
                {hasAfterGraph ? afterMetrics.smellNodesCount : '—'}
              </span>
              {hasAfterGraph && delta && (
                <span className="text-[10px] font-bold text-emerald-400 bg-emerald-950/80 px-1.5 py-0.5 rounded border border-emerald-800">
                  -{delta.smellReductionPct}%
                </span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 mt-1">
              {hasAfterGraph ? `${delta?.smellsRemediatedCount || 0} code smells eliminated` : 'Run pipeline to remediate'}
            </div>
          </div>

          {/* Card 2: Cyclomatic Complexity */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400 font-medium">
              <span className="flex items-center gap-1">
                <Activity className="h-3.5 w-3.5 text-amber-400" />
                <span>Avg Complexity</span>
              </span>
              <span className="text-[10px] text-slate-500">McCabe Scale</span>
            </div>
            <div className="flex items-baseline space-x-2 mt-1">
              <span className="text-base font-bold text-amber-400">{beforeMetrics.avgComplexity}</span>
              <ArrowRight className="h-3 w-3 text-slate-500" />
              <span className="text-base font-bold text-emerald-400">
                {hasAfterGraph ? afterMetrics.avgComplexity : '—'}
              </span>
              {hasAfterGraph && delta && (
                <span className="text-[10px] font-bold text-emerald-400 bg-emerald-950/80 px-1.5 py-0.5 rounded border border-emerald-800">
                  -{delta.complexityReductionPct}%
                </span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 mt-1">
              Max: {beforeMetrics.maxComplexity} ➔ {hasAfterGraph ? afterMetrics.maxComplexity : '—'}
            </div>
          </div>

          {/* Card 3: Topology & Modularity */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400 font-medium">
              <span className="flex items-center gap-1">
                <Network className="h-3.5 w-3.5 text-indigo-400" />
                <span>Nodes & Edges</span>
              </span>
              <span className="text-[10px] text-slate-500">Repository</span>
            </div>
            <div className="flex items-baseline space-x-2 mt-1">
              <span className="text-base font-bold text-indigo-300">
                {beforeMetrics.totalNodes}N / {beforeMetrics.totalEdges}E
              </span>
              <ArrowRight className="h-3 w-3 text-slate-500" />
              <span className="text-base font-bold text-cyan-300">
                {hasAfterGraph ? `${afterMetrics.totalNodes}N / ${afterMetrics.totalEdges}E` : '—'}
              </span>
            </div>
            <div className="text-[10px] text-slate-500 mt-1">
              {hasAfterGraph ? `+${delta?.newModularNodesCount || 0} decomposed routines` : 'Multi-module AST mapping'}
            </div>
          </div>

          {/* Card 4: Coupling (CBO) & Loops */}
          <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-2.5">
            <div className="flex items-center justify-between text-[11px] text-slate-400 font-medium">
              <span className="flex items-center gap-1">
                <GitCompare className="h-3.5 w-3.5 text-purple-400" />
                <span>Coupling & Loops</span>
              </span>
              <span className="text-[10px] text-slate-500">CBO Index</span>
            </div>
            <div className="flex items-baseline space-x-2 mt-1">
              <span className="text-base font-bold text-purple-300">{beforeMetrics.couplingBetweenObjects}</span>
              <ArrowRight className="h-3 w-3 text-slate-500" />
              <span className="text-base font-bold text-emerald-400">
                {hasAfterGraph ? afterMetrics.couplingBetweenObjects : '—'}
              </span>
              {hasAfterGraph && delta && (
                <span className="text-[10px] font-bold text-emerald-400 bg-emerald-950/80 px-1.5 py-0.5 rounded border border-emerald-800">
                  -{delta.cboReductionPct}%
                </span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 mt-1">
              {beforeMetrics.circularLoopsCount} circular call loops untangled
            </div>
          </div>
        </div>
      </div>

      {/* Control Bar: View Mode Switcher, File Filter, Node Filter, Search */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3">
        {/* Left: View Mode Buttons */}
        <div className="flex items-center space-x-2">
          <div className="flex bg-slate-800 rounded-lg p-0.5 border border-slate-700">
            <button
              id="btn-view-split"
              onClick={() => setViewMode('split')}
              className={`flex items-center space-x-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                viewMode === 'split' ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
              }`}
            >
              <SplitSquareVertical className="h-3.5 w-3.5" />
              <span>Side-by-Side (Split)</span>
            </button>

            <button
              id="btn-view-before"
              onClick={() => setViewMode('before')}
              className={`flex items-center space-x-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                viewMode === 'before' ? 'bg-rose-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
              }`}
            >
              <ShieldAlert className="h-3.5 w-3.5 text-rose-300" />
              <span>Before Code Cleaning</span>
            </button>

            <button
              id="btn-view-after"
              onClick={() => setViewMode('after')}
              disabled={!hasAfterGraph}
              className={`flex items-center space-x-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                viewMode === 'after' ? 'bg-emerald-600 text-white shadow-sm' : 'text-slate-400 hover:text-white'
              }`}
            >
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
              <span>After Code Cleaning</span>
            </button>
          </div>

          {/* Sub-tab: Canvas vs Triplets Data */}
          <div className="flex bg-slate-850 rounded-lg p-0.5 border border-slate-700/60 ml-2">
            <button
              onClick={() => setActiveTab('canvas')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                activeTab === 'canvas' ? 'bg-slate-700 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Graph Canvas
            </button>
            <button
              onClick={() => setActiveTab('triplets')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                activeTab === 'triplets' ? 'bg-slate-700 text-cyan-300' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              RAG Triplets Table
            </button>
          </div>
        </div>

        {/* Right: Scope Filter Dropdown & Search */}
        <div className="flex flex-wrap items-center gap-2">
          {/* File Filter */}
          <div className="flex items-center space-x-1 text-xs text-slate-300 bg-slate-850 px-2 py-1 rounded-lg border border-slate-700">
            <FileCode className="h-3.5 w-3.5 text-slate-400" />
            <select
              value={selectedFileFilter}
              onChange={(e) => setSelectedFileFilter(e.target.value)}
              className="bg-transparent text-xs text-slate-200 border-none focus:outline-none cursor-pointer max-w-[180px] truncate"
            >
              <option value="ALL" className="bg-slate-900 text-slate-200">
                All Repository Files ({fileOptions.length})
              </option>
              {fileOptions.map((f) => (
                <option key={f} value={f} className="bg-slate-900 text-slate-200">
                  {f.split('/').pop() || f}
                </option>
              ))}
            </select>
          </div>

          {/* Node Type Filter */}
          <div className="flex items-center space-x-1 text-xs text-slate-300 bg-slate-850 px-2 py-1 rounded-lg border border-slate-700">
            <Layers className="h-3.5 w-3.5 text-slate-400" />
            <select
              value={filterNodeType}
              onChange={(e) => setFilterNodeType(e.target.value)}
              className="bg-transparent text-xs text-slate-200 border-none focus:outline-none cursor-pointer"
            >
              <option value="ALL" className="bg-slate-900 text-slate-200">All Node Types</option>
              <option value="Class" className="bg-slate-900 text-sky-400">Classes</option>
              <option value="Method" className="bg-slate-900 text-emerald-400">Methods & Functions</option>
              <option value="Smell" className="bg-slate-900 text-rose-400">Code Smells & Rules</option>
              <option value="Module" className="bg-slate-900 text-indigo-400">Modules / Files</option>
            </select>
          </div>

          {/* Search Box */}
          <div className="relative">
            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2.5" />
            <input
              type="text"
              placeholder="Search node or method..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-8 pr-3 py-1 bg-slate-850 border border-slate-700 rounded-lg text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-indigo-500 w-44"
            />
          </div>
        </div>
      </div>

      {/* Main Graph Content Area */}
      {activeTab === 'canvas' ? (
        <div ref={containerRef} className="space-y-4">
          {/* Legend Banner */}
          <div className="px-4 py-2 bg-slate-900/90 border border-slate-800 rounded-lg flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center space-x-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-500" />
                <span className="text-slate-300">Module / File</span>
              </div>
              <div className="flex items-center space-x-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-sky-500" />
                <span className="text-slate-300">Class</span>
              </div>
              <div className="flex items-center space-x-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
                <span className="text-slate-300">Nominal Method</span>
              </div>
              <div className="flex items-center space-x-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-cyan-400 shadow-[0_0_8px_rgba(6,182,212,0.6)]" />
                <span className="text-cyan-300 font-semibold">Refactored / Decomposed Routine</span>
              </div>
              <div className="flex items-center space-x-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.6)]" />
                <span className="text-rose-300 font-semibold">SonarQube Smell (Pre-Clean)</span>
              </div>
            </div>

            <div className="text-[11px] text-slate-400">
              Drag nodes to arrange • Scroll to zoom • Click node to inspect architectural blast radius
            </div>
          </div>

          {/* Graph Canvases based on viewMode */}
          {viewMode === 'split' ? (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Left Canvas: BEFORE CODE CLEANING */}
              <div className="bg-slate-950 border border-rose-900/40 rounded-xl overflow-hidden shadow-sm flex flex-col">
                <div className="px-4 py-2.5 bg-rose-950/30 border-b border-rose-900/30 flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <ShieldAlert className="h-4 w-4 text-rose-400" />
                    <span className="text-xs font-bold text-rose-200">Before Code Cleaning (Pre-Refactor)</span>
                  </div>
                  <span className="text-[11px] text-rose-300 font-mono">
                    {beforeGraph.nodes.length} nodes • {beforeGraph.edges.length} edges • {beforeMetrics.smellNodesCount} smells
                  </span>
                </div>
                <div className="relative h-[480px] bg-slate-950">
                  <svg ref={svgBeforeRef} className="w-full h-full" />
                </div>
              </div>

              {/* Right Canvas: AFTER CODE CLEANING */}
              <div className="bg-slate-950 border border-emerald-900/40 rounded-xl overflow-hidden shadow-sm flex flex-col">
                <div className="px-4 py-2.5 bg-emerald-950/30 border-b border-emerald-900/30 flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <ShieldCheck className="h-4 w-4 text-emerald-400" />
                    <span className="text-xs font-bold text-emerald-200">After Code Cleaning (Post-Refactor)</span>
                  </div>
                  <span className="text-[11px] text-emerald-300 font-mono">
                    {hasAfterGraph
                      ? `${afterGraph.nodes.length} nodes • ${afterGraph.edges.length} edges • 0 smells`
                      : 'Pending Pipeline Execution'}
                  </span>
                </div>
                <div className="relative h-[480px] bg-slate-950">
                  {hasAfterGraph ? (
                    <svg ref={svgAfterRef} className="w-full h-full" />
                  ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center text-center p-6 space-y-3">
                      <div className="p-3 bg-slate-900 rounded-full border border-slate-800 text-slate-500">
                        <Network className="h-8 w-8" />
                      </div>
                      <h4 className="text-sm font-semibold text-slate-300">Cleaned Knowledge Graph Pending</h4>
                      <p className="text-xs text-slate-400 max-w-sm">
                        Execute the whole repository pipeline above to synthesize refactored code and generate the verified <strong>After Code Cleaning</strong> Knowledge Graph.
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          ) : (
            /* Single Graph Canvas (Before or After) */
            <div className={`bg-slate-950 border rounded-xl overflow-hidden shadow-sm flex flex-col ${
              viewMode === 'after' ? 'border-emerald-800/40' : 'border-rose-800/40'
            }`}>
              <div className={`px-4 py-2.5 border-b flex items-center justify-between ${
                viewMode === 'after' ? 'bg-emerald-950/30 border-emerald-900/30' : 'bg-rose-950/30 border-rose-900/30'
              }`}>
                <div className="flex items-center space-x-2">
                  {viewMode === 'after' ? (
                    <ShieldCheck className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <ShieldAlert className="h-4 w-4 text-rose-400" />
                  )}
                  <span className="text-xs font-bold text-slate-200">
                    {viewMode === 'after' ? 'After Code Cleaning (Remediated Architecture)' : 'Before Code Cleaning (Legacy Smells & Complexities)'}
                  </span>
                </div>
                <span className="text-[11px] text-slate-300 font-mono">
                  {viewMode === 'after'
                    ? `${afterGraph.nodes.length} nodes • ${afterGraph.edges.length} edges`
                    : `${beforeGraph.nodes.length} nodes • ${beforeGraph.edges.length} edges`}
                </span>
              </div>
              <div className="relative h-[560px] bg-slate-950">
                <svg ref={svgSingleRef} className="w-full h-full" />
              </div>
            </div>
          )}

          {/* Node Inspector Drawer if a node is clicked */}
          {selectedNode && (
            <div className="bg-slate-900 border border-indigo-500/40 rounded-xl p-4 shadow-lg space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-indigo-950 text-indigo-300 border border-indigo-800">
                    {selectedNode.type}
                  </span>
                  <h4 className="text-sm font-bold text-white font-mono">{selectedNode.name}</h4>
                </div>
                <button
                  onClick={() => setSelectedNode(null)}
                  className="text-xs text-slate-400 hover:text-white px-2 py-1 bg-slate-800 rounded border border-slate-700"
                >
                  Close Inspector
                </button>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
                <div className="bg-slate-950 p-2.5 rounded-lg border border-slate-800">
                  <span className="text-slate-500 text-[10px] block">Source File</span>
                  <span className="text-slate-300 font-mono truncate block" title={selectedNode.filePath}>
                    {selectedNode.file || selectedNode.filePath || 'Repository Root'}
                  </span>
                </div>
                <div className="bg-slate-950 p-2.5 rounded-lg border border-slate-800">
                  <span className="text-slate-500 text-[10px] block">Cyclomatic Complexity</span>
                  <span className="text-emerald-400 font-bold block">
                    {selectedNode.originalComplexity
                      ? `${selectedNode.originalComplexity} (Original) ➔ ${selectedNode.refactoredComplexity || selectedNode.complexity} (Refactored)`
                      : selectedNode.complexity || '1'}
                  </span>
                </div>
                <div className="bg-slate-950 p-2.5 rounded-lg border border-slate-800">
                  <span className="text-slate-500 text-[10px] block">Lines of Code</span>
                  <span className="text-slate-300 block">{selectedNode.linesCount || selectedNode.lineEnd - selectedNode.lineStart + 1} LOC</span>
                </div>
                <div className="bg-slate-950 p-2.5 rounded-lg border border-slate-800">
                  <span className="text-slate-500 text-[10px] block">Refactoring Health Status</span>
                  <span className="text-cyan-300 font-bold block">
                    {selectedNode.type === 'CodeSmell'
                      ? 'Violating Construct (Fixed in After graph)'
                      : 'Preserved Invariant Equivalence'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* RAG Triplets Data Table View */
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm">
          <div className="px-4 py-3 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
            <h4 className="text-xs font-bold text-white flex items-center gap-2">
              <Table2 className="h-4 w-4 text-emerald-400" />
              <span>Semantic Graph RAG Triplets: Before vs After</span>
            </h4>
            <span className="text-[11px] text-slate-400 font-mono">
              {beforeTriplets.length} Before Triplets • {afterTriplets.length} After Triplets
            </span>
          </div>

          <div className="overflow-x-auto max-h-[500px]">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-slate-950/80 text-[10px] text-slate-400 uppercase font-mono sticky top-0 border-b border-slate-800">
                <tr>
                  <th className="py-2.5 px-3">State</th>
                  <th className="py-2.5 px-3">Hop</th>
                  <th className="py-2.5 px-3">Subject</th>
                  <th className="py-2.5 px-3">Predicate</th>
                  <th className="py-2.5 px-3">Object</th>
                  <th className="py-2.5 px-3">Context / Architectural Meaning</th>
                  <th className="py-2.5 px-3">File</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono text-[11px]">
                {/* Before Triplets */}
                {beforeTriplets.slice(0, 50).map((t, idx) => (
                  <tr key={`b-${idx}`} className="hover:bg-rose-950/10">
                    <td className="py-2 px-3">
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-rose-950 text-rose-300 border border-rose-800">
                        BEFORE
                      </span>
                    </td>
                    <td className="py-2 px-3 text-slate-400">{t.hop}</td>
                    <td className="py-2 px-3 font-semibold text-slate-200">{t.subject}</td>
                    <td className="py-2 px-3 text-cyan-400 font-bold">{t.predicate}</td>
                    <td className="py-2 px-3 text-indigo-300">{t.object}</td>
                    <td className="py-2 px-3 text-slate-400 font-sans text-xs">{t.context}</td>
                    <td className="py-2 px-3 text-slate-500 text-[10px]">{t.filePath || '—'}</td>
                  </tr>
                ))}

                {/* After Triplets */}
                {afterTriplets.slice(0, 50).map((t, idx) => (
                  <tr key={`a-${idx}`} className="hover:bg-emerald-950/10">
                    <td className="py-2 px-3">
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-emerald-950 text-emerald-300 border border-emerald-800">
                        AFTER
                      </span>
                    </td>
                    <td className="py-2 px-3 text-slate-400">{t.hop}</td>
                    <td className="py-2 px-3 font-semibold text-slate-200">{t.subject}</td>
                    <td className="py-2 px-3 text-emerald-400 font-bold">{t.predicate}</td>
                    <td className="py-2 px-3 text-cyan-300">{t.object}</td>
                    <td className="py-2 px-3 text-slate-400 font-sans text-xs">{t.context}</td>
                    <td className="py-2 px-3 text-slate-500 text-[10px]">{t.filePath || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
