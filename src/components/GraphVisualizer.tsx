import React, { useState, useEffect, useRef } from 'react';
import { CodeKnowledgeGraph, AstNode, AstEdge } from '../types';
import { Network, ZoomIn, ZoomOut, RotateCcw, Search, Layers, Table2, Info } from 'lucide-react';
import * as d3 from 'd3';

interface GraphVisualizerProps {
  graph: CodeKnowledgeGraph;
  selectedNodeId?: string | null;
  onSelectNode?: (nodeId: string | null) => void;
}

export const GraphVisualizer: React.FC<GraphVisualizerProps> = ({
  graph,
  selectedNodeId,
  onSelectNode,
}) => {
  const svgRef = useRef<SVGSVGElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [activeTab, setActiveTab] = useState<'visual' | 'tables'>('visual');
  const [filterType, setFilterType] = useState<string>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [hoveredNode, setHoveredNode] = useState<AstNode | null>(null);

  // Force-directed graph simulation
  useEffect(() => {
    if (!svgRef.current || !containerRef.current || graph.nodes.length === 0 || activeTab !== 'visual') return;

    const width = containerRef.current.clientWidth || 700;
    const height = 450;

    const svg = d3.select(svgRef.current);
    svg.selectAll('*').remove();

    // Defs for arrowheads
    const defs = svg.append('defs');
    defs.append('marker')
      .attr('id', 'arrow-affects')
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
      .attr('id', 'arrow-calls')
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 22)
      .attr('refY', 0)
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M0,-5L10,0L0,5')
      .attr('fill', '#64748b');

    defs.append('marker')
      .attr('id', 'arrow-contains')
      .attr('viewBox', '0 -5 10 10')
      .attr('refX', 22)
      .attr('refY', 0)
      .attr('markerWidth', 6)
      .attr('markerHeight', 6)
      .attr('orient', 'auto')
      .append('path')
      .attr('d', 'M0,-5L10,0L0,5')
      .attr('fill', '#38bdf8');

    const g = svg.append('g');

    // Zoom setup
    const zoom = d3.zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.3, 3])
      .on('zoom', (event) => {
        g.attr('transform', event.transform);
      });

    svg.call(zoom);

    // Deep copy and validate nodes & edges for d3 mutation
    const nodesData = graph.nodes.map((d) => ({ ...d }));
    const validNodeIds = new Set(nodesData.map((d) => d.id));
    const edgesData = graph.edges
      .filter((d) => validNodeIds.has(d.source) && validNodeIds.has(d.target))
      .map((d) => ({ ...d }));

    // Create simulation
    const simulation = d3.forceSimulation(nodesData as any)
      .force('link', d3.forceLink(edgesData).id((d: any) => d.id).distance(90))
      .force('charge', d3.forceManyBody().strength(-300))
      .force('center', d3.forceCenter(width / 2, height / 2))
      .force('collision', d3.forceCollide().radius(35));

    // Draw Links
    const link = g.append('g')
      .attr('class', 'links')
      .selectAll('line')
      .data(edgesData)
      .enter()
      .append('line')
      .attr('stroke', (d: any) => {
        if (d.relation === 'AFFECTS') return '#f43f5e';
        if (d.relation === 'CONTAINS') return '#0284c7';
        if (d.relation === 'INHERITS') return '#a855f7';
        return '#64748b';
      })
      .attr('stroke-width', (d: any) => (d.relation === 'AFFECTS' ? 2 : 1.5))
      .attr('stroke-dasharray', (d: any) => (d.relation === 'CALLS' ? '4,4' : 'none'))
      .attr('marker-end', (d: any) => (d.relation === 'AFFECTS' ? 'url(#arrow-affects)' : d.relation === 'CONTAINS' ? 'url(#arrow-contains)' : 'url(#arrow-calls)'));

    // Link Labels
    const linkText = g.append('g')
      .attr('class', 'link-labels')
      .selectAll('text')
      .data(edgesData)
      .enter()
      .append('text')
      .attr('font-size', '9px')
      .attr('font-family', 'ui-monospace, monospace')
      .attr('fill', '#94a3b8')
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
      .call(d3.drag<SVGGElement, any>()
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
        if (d.type === 'Class') return 24;
        if (d.type === 'CodeSmell' || d.type === 'SonarQubeRule') return 18;
        return 20;
      })
      .attr('fill', (d: any) => {
        if (d.type === 'Class') return '#0284c7'; // Sky Blue
        if (d.type === 'Method' || d.type === 'Function') return '#10b981'; // Emerald Green
        if (d.type === 'CodeSmell') return '#f43f5e'; // Rose / Salmon
        if (d.type === 'SonarQubeRule') return '#f59e0b'; // Amber
        return '#64748b';
      })
      .attr('stroke', (d: any) => (d.id === selectedNodeId ? '#ffffff' : '#0f172a'))
      .attr('stroke-width', (d: any) => (d.id === selectedNodeId ? 3 : 1.5))
      .attr('opacity', 0.95);

    // Node Text Label
    node.append('text')
      .attr('dy', 32)
      .attr('text-anchor', 'middle')
      .attr('font-size', '10px')
      .attr('font-weight', '600')
      .attr('font-family', 'system-ui, sans-serif')
      .attr('fill', '#f1f5f9')
      .text((d: any) => {
        const name = d.name || d.id;
        return name.length > 14 ? name.substring(0, 12) + '..' : name;
      });

    // Node Icon / Short Label inside circle
    node.append('text')
      .attr('dy', 4)
      .attr('text-anchor', 'middle')
      .attr('font-size', '10px')
      .attr('font-weight', 'bold')
      .attr('fill', '#ffffff')
      .text((d: any) => {
        if (d.type === 'Class') return 'C';
        if (d.type === 'Method') return 'M';
        if (d.type === 'Function') return 'F';
        if (d.type === 'CodeSmell') return '⚠️';
        if (d.type === 'SonarQubeRule') return 'SQ';
        return 'N';
      });

    // Interactions
    node.on('mouseover', (_event, d: any) => {
      setHoveredNode(d);
    });

    node.on('mouseout', () => {
      setHoveredNode(null);
    });

    node.on('click', (_event, d: any) => {
      if (onSelectNode) onSelectNode(d.id);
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
        .attr('y', (d: any) => (d.source.y + d.target.y) / 2 - 4);

      node.attr('transform', (d: any) => `translate(${d.x},${d.y})`);
    });

    return () => {
      simulation.stop();
    };
  }, [graph, selectedNodeId, activeTab]);

  return (
    <div id="architectural-knowledge-graph-panel" className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-sm flex flex-col h-full">
      {/* Top Header */}
      <div className="px-4 py-2.5 bg-slate-850 border-b border-slate-800 flex items-center justify-between">
        <div className="flex items-center space-x-2">
          <Network className="h-4 w-4 text-cyan-400" />
          <span className="text-xs font-semibold text-slate-200">Architectural Knowledge Graph</span>
          <span className="text-[11px] text-slate-400 font-mono">
            {graph.nodes.length} nodes • {graph.edges.length} edges
          </span>
        </div>

        {/* View Switcher (Visual vs Dataframe Tables) */}
        <div className="flex items-center space-x-2">
          <div className="flex bg-slate-800 rounded-lg p-0.5 border border-slate-700">
            <button
              id="tab-graph-visual"
              onClick={() => setActiveTab('visual')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                activeTab === 'visual' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Graph Canvas
            </button>
            <button
              id="tab-graph-tables"
              onClick={() => setActiveTab('tables')}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                activeTab === 'tables' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Data Tables
            </button>
          </div>
        </div>
      </div>

      {/* Legend & Legend Info */}
      <div className="px-4 py-1.5 bg-slate-950/80 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center space-x-4">
          <div className="flex items-center space-x-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-sky-500" />
            <span className="text-slate-300">Class</span>
          </div>
          <div className="flex items-center space-x-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
            <span className="text-slate-300">Method/Func</span>
          </div>
          <div className="flex items-center space-x-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-500" />
            <span className="text-slate-300">Code Smell</span>
          </div>
          <div className="flex items-center space-x-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
            <span className="text-slate-300">SonarQube</span>
          </div>
        </div>

        <span className="text-slate-400 text-[10px]">
          Drag nodes to arrange • Scroll to zoom
        </span>
      </div>

      {/* Main Content Area */}
      <div ref={containerRef} className="relative flex-1 min-h-[380px] bg-slate-950 overflow-hidden">
        {activeTab === 'visual' ? (
          <>
            <svg ref={svgRef} className="w-full h-full min-h-[380px]" />

            {/* Hovered Node Tooltip HUD */}
            {hoveredNode && (
              <div className="absolute bottom-3 left-3 bg-slate-900/95 border border-slate-700 p-3 rounded-lg shadow-xl text-xs max-w-xs backdrop-blur-sm pointer-events-none animate-in fade-in duration-150">
                <div className="flex items-center space-x-2 mb-1">
                  <span className={`w-2 h-2 rounded-full ${
                    hoveredNode.type === 'Class' ? 'bg-sky-400' : hoveredNode.type === 'CodeSmell' ? 'bg-rose-400' : 'bg-emerald-400'
                  }`} />
                  <span className="font-bold text-white font-mono">{hoveredNode.name}</span>
                  <span className="text-[10px] px-1.5 py-0.5 bg-slate-800 text-slate-300 rounded">
                    {hoveredNode.type}
                  </span>
                </div>
                <div className="text-slate-300 space-y-0.5 text-[11px]">
                  {hoveredNode.linesCount && <div>Lines: <span className="text-slate-100 font-mono">{hoveredNode.linesCount}</span></div>}
                  {hoveredNode.paramCount !== undefined && <div>Parameters: <span className="text-slate-100 font-mono">{hoveredNode.paramCount}</span></div>}
                  {hoveredNode.complexity !== undefined && <div>Cyclomatic Complexity: <span className="text-amber-300 font-mono">{hoveredNode.complexity}</span></div>}
                  {hoveredNode.methodsCount !== undefined && <div>Methods: <span className="text-slate-100 font-mono">{hoveredNode.methodsCount}</span></div>}
                  <div>Span: <span className="text-slate-400 font-mono">Lines {hoveredNode.lineStart} - {hoveredNode.lineEnd}</span></div>
                </div>
              </div>
            )}
          </>
        ) : (
          /* Tables View matching Streamlit col1/col2 dataframes */
          <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4 h-full overflow-auto text-xs">
            {/* Nodes Table */}
            <div className="bg-slate-900 rounded-lg border border-slate-800 overflow-hidden flex flex-col">
              <div className="px-3 py-2 bg-slate-850 border-b border-slate-800 font-semibold text-slate-300">
                Knowledge Graph Nodes ({graph.nodes.length})
              </div>
              <div className="overflow-auto max-h-[320px]">
                <table className="w-full text-left">
                  <thead className="bg-slate-925 text-slate-400 font-mono text-[10px]">
                    <tr>
                      <th className="p-2">Node</th>
                      <th className="p-2">Type</th>
                      <th className="p-2">Metrics</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 font-mono text-[11px] text-slate-300">
                    {graph.nodes.map((n, i) => (
                      <tr key={i} className="hover:bg-slate-800/40">
                        <td className="p-2 font-bold text-slate-200">{n.name}</td>
                        <td className="p-2">
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-300">
                            {n.type}
                          </span>
                        </td>
                        <td className="p-2 text-slate-400 text-[10px]">
                          {n.type === 'Method' ? `L:${n.linesCount} P:${n.paramCount} C:${n.complexity}` : n.type === 'Class' ? `Methods:${n.methodsCount}` : `L${n.lineStart}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Edges Table */}
            <div className="bg-slate-900 rounded-lg border border-slate-800 overflow-hidden flex flex-col">
              <div className="px-3 py-2 bg-slate-850 border-b border-slate-800 font-semibold text-slate-300">
                Knowledge Graph Edges ({graph.edges.length})
              </div>
              <div className="overflow-auto max-h-[320px]">
                <table className="w-full text-left">
                  <thead className="bg-slate-925 text-slate-400 font-mono text-[10px]">
                    <tr>
                      <th className="p-2">Source</th>
                      <th className="p-2">Relation</th>
                      <th className="p-2">Target</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 font-mono text-[11px] text-slate-300">
                    {graph.edges.map((e, i) => (
                      <tr key={i} className="hover:bg-slate-800/40">
                        <td className="p-2 text-rose-300">{e.source}</td>
                        <td className="p-2">
                          <span className="px-1.5 py-0.5 rounded bg-indigo-950 text-indigo-300 border border-indigo-800/50 text-[10px]">
                            {e.relation}
                          </span>
                        </td>
                        <td className="p-2 text-sky-300">{e.target}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
