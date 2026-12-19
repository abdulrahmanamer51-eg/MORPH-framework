import { AstNode, AstEdge, CodeSmell, SupportedLanguage, SonarQubeIssue, CodeKnowledgeGraph } from '../types';

/**
 * MORPH_STUDY_COMPAT=1 (Node only): reproduce the graph and Graph RAG context exactly as executed in the study's experiments
 * E1-E8 (Java parser without CALLS edges, Graph RAG edge lookup by node name). Used for follow-up runs that must stay
 * comparable with E8.
 */
export const STUDY_COMPAT = typeof process !== 'undefined' && process.env?.MORPH_STUDY_COMPAT === '1';

/** SonarQube remediation effort ("5min", "1h30min", "2d"; 1d = 8h) in minutes; undefined if Sonar reported none. */
export function sonarEffortMinutes(issue: Pick<SonarQubeIssue, 'effort' | 'debt'>): number | undefined {
  const raw = issue.effort || issue.debt;
  if (!raw) return undefined;
  const unit = { d: 480, h: 60, min: 1 } as const;
  let total = 0;
  for (const m of raw.matchAll(/(\d+)\s*(d|h|min)/g)) total += Number(m[1]) * unit[m[2] as keyof typeof unit];
  return total || undefined;
}

/** A heuristic smell spanning the issue line already covers this Sonar rule (e.g. MR:TOO_MANY_PARAMS ~ java:S107). */
const coveredByHeuristic = (smells: CodeSmell[], issue: SonarQubeIssue) =>
  smells.some((s) => s.category === 'Heuristic' && !!s.metrics?.sonarEquivalent && s.metrics.sonarEquivalent === issue.rule.split(':').pop() &&
    s.lineStart <= issue.line && issue.line <= s.lineEnd);

export function parseSourceCode(
  sourceCode: string,
  language: SupportedLanguage,
  sqIssues: SonarQubeIssue[] = [],
  thresholds = { maxMethodLines: 10, maxParams: 3, maxComplexity: 3, maxClassMethods: 5 }
): { graph: CodeKnowledgeGraph; smells: CodeSmell[] } {
  const lines = sourceCode.split('\n');
  const nodes: AstNode[] = [];
  const edges: AstEdge[] = [];
  const smells: CodeSmell[] = [];

  if (language === 'Python') {
    parsePython(sourceCode, lines, nodes, edges, smells, thresholds, sqIssues);
  } else if (language === 'Java') {
    parseJava(sourceCode, lines, nodes, edges, smells, thresholds, sqIssues);
  } else {
    parseJsTs(sourceCode, lines, nodes, edges, smells, thresholds, sqIssues);
  }

  // Attach standalone SonarQube issues if any weren't bound to classes/methods
  sqIssues.forEach((issue) => {
    const existingSmell = smells.find((s) => s.id === `SQ_${issue.key}_L${issue.line}` || s.id === `SQ_${issue.key}`);
    if (!existingSmell && !coveredByHeuristic(smells, issue)) {
      const smellId = `SQ_${issue.key}_L${issue.line}`;
      const targetNode = nodes.find((n) => n.lineStart <= issue.line && issue.line <= n.lineEnd) || nodes[0];
      const targetName = targetNode ? targetNode.name : 'Module';

      const sqSmell: CodeSmell = {
        id: smellId,
        name: `SonarQube: ${issue.rule.split(':').pop() || issue.type}`,
        category: 'SonarQube',
        affectedNode: targetName,
        nodeType: targetNode ? (targetNode.type as any) : 'Module',
        severity: issue.severity || 'MAJOR',
        description: issue.message,
        lineStart: issue.line,
        lineEnd: issue.line,
        metrics: { debtMinutes: sonarEffortMinutes(issue), ruleId: issue.rule },
        riskScore: issue.severity === 'CRITICAL' || issue.severity === 'BLOCKER' ? 0.7 : 0.35,
        debtScore: issue.severity === 'BLOCKER' ? 9 : issue.severity === 'CRITICAL' ? 8 : 5,
      };

      smells.push(sqSmell);
      nodes.push({
        id: smellId,
        name: sqSmell.name,
        type: 'SonarQubeRule',
        lineStart: issue.line,
        lineEnd: issue.line,
      });

      if (targetNode) {
        edges.push({
          source: smellId,
          target: targetNode.id,
          relation: 'AFFECTS',
        });
      }
    }
  });

  // Deduplicate and normalize nodes and edges
  const nodeMap = new Map<string, AstNode>();
  nodes.forEach((n) => {
    if (!nodeMap.has(n.id)) {
      nodeMap.set(n.id, n);
    }
  });
  const validNodes = Array.from(nodeMap.values());

  // Map any target that matches name or id to node's canonical id
  const nameToId = new Map<string, string>();
  validNodes.forEach((n) => {
    nameToId.set(n.id, n.id);
    if (n.name) nameToId.set(n.name, n.id);
  });
  // CALLS: resolve to a method of this file (first declaration of that name); otherwise keep the callee name as
  // "call::<name>" so the repository graph can resolve it in another file.
  const methodByName = new Map<string, string>();
  validNodes.forEach((n) => {
    if ((n.type === 'Method' || n.type === 'Function') && !methodByName.has(n.name)) methodByName.set(n.name, n.id);
  });
  const classNames = new Set(validNodes.filter((n) => n.type === 'Class').map((n) => n.name));
  edges.forEach((e) => {
    if (e.relation === 'CALLS' && !e.target.startsWith('call::')) {
      const [qual, name] = e.target.includes('.') ? e.target.split('.') : [null, e.target];
      const local = !qual || classNames.has(qual) ? methodByName.get(name) : undefined;
      // unresolved unqualified calls (inherited or statically imported methods) are dropped; Class.m is resolved repo-wide
      e.target = local ?? (qual ? `call::${e.target}` : '');
      if (e.target.startsWith('call::')) nameToId.set(e.target, e.target);
    }
  });

  const normalizedEdges: AstEdge[] = [];
  const edgeSeen = new Set<string>();

  edges.forEach((e) => {
    const srcId = nameToId.get(e.source);
    const tgtId = nameToId.get(e.target);
    if (srcId && tgtId && srcId !== tgtId) {
      const key = `${srcId}->${tgtId}:${e.relation}`;
      if (!edgeSeen.has(key)) {
        edgeSeen.add(key);
        normalizedEdges.push({
          source: srcId,
          target: tgtId,
          relation: e.relation,
        });
      }
    }
  });

  return {
    graph: { nodes: validNodes, edges: normalizedEdges },
    smells,
  };
}

function parsePython(
  source: string,
  lines: string[],
  nodes: AstNode[],
  edges: AstEdge[],
  smells: CodeSmell[],
  thresholds: any,
  sqIssues: SonarQubeIssue[]
) {
  let currentClass: AstNode | null = null;
  let classMethodsCount = 0;
  const methodsInClass: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    const lineNum = i + 1;

    // Detect Class
    const classMatch = trimmed.match(/^class\s+([A-Za-z0-9_]+)(?:\(([^)]+)\))?:/);
    if (classMatch) {
      const className = classMatch[1];
      const superClass = classMatch[2];

      // End previous class if needed
      if (currentClass) {
        finalizeClass(currentClass, classMethodsCount, nodes, edges, smells, thresholds, sqIssues);
      }

      currentClass = {
        id: className,
        name: className,
        type: 'Class',
        lineStart: lineNum,
        lineEnd: lines.length,
        methodsCount: 0,
        dependencies: superClass ? [superClass.trim()] : [],
      };
      classMethodsCount = 0;
      nodes.push(currentClass);

      if (superClass) {
        edges.push({ source: className, target: superClass.trim(), relation: 'INHERITS' });
      }
    }

    // Detect Function / Method
    const defMatch = trimmed.match(/^def\s+([A-Za-z0-9_]+)\s*\(([^)]*)\):/);
    if (defMatch) {
      const funcName = defMatch[1];
      const paramsRaw = defMatch[2].trim();
      const rawParams = paramsRaw ? paramsRaw.split(',').map((p) => p.trim()).filter(Boolean) : [];
      // ignore self/cls in Python
      const filteredParams = rawParams.filter((p) => p !== 'self' && p !== 'cls');
      const paramCount = filteredParams.length;

      // Find method end by indent or EOF
      let endLine = lineNum;
      const baseIndent = rawLine.search(/\S/);
      let complexity = 1;
      let hasCalls: string[] = [];

      for (let j = i + 1; j < lines.length; j++) {
        const nextRaw = lines[j];
        if (!nextRaw.trim()) continue;
        const nextIndent = nextRaw.search(/\S/);
        if (nextIndent <= baseIndent && (nextRaw.trim().startsWith('def ') || nextRaw.trim().startsWith('class '))) {
          break;
        }
        endLine = j + 1;

        // Count cyclomatic complexity keywords
        const nt = nextRaw.trim();
        if (nt.match(/\b(if|elif|for|while|try|except|with)\b/)) {
          complexity++;
        }
        // Extract calls
        const callMatches = nt.match(/([a-zA-Z0-9_]+)\(/g);
        if (callMatches) {
          callMatches.forEach((cm) => {
            const clean = cm.replace('(', '');
            if (!['print', 'len', 'range', 'int', 'str', 'float', 'list', 'dict', 'sum'].includes(clean) && clean !== funcName) {
              if (!hasCalls.includes(clean)) hasCalls.push(clean);
            }
          });
        }
      }

      const methodLines = endLine - lineNum + 1;
      const methodId = `${funcName}_L${lineNum}`;
      const methodNode: AstNode = {
        id: methodId,
        name: funcName,
        type: currentClass ? 'Method' : 'Function',
        lineStart: lineNum,
        lineEnd: endLine,
        linesCount: methodLines,
        paramCount: paramCount,
        complexity: complexity,
        calls: hasCalls,
      };
      nodes.push(methodNode);

      if (currentClass) {
        classMethodsCount++;
        methodsInClass.push(funcName);
        edges.push({ source: currentClass.id, target: methodId, relation: 'CONTAINS' });
      }

      hasCalls.forEach((callee) => {
        edges.push({ source: methodId, target: callee, relation: 'CALLS' });
      });

      // Smells evaluation
      evaluateMethodSmells(methodNode, smells, nodes, edges, thresholds, sqIssues);
    }
  }

  if (currentClass) {
    finalizeClass(currentClass, classMethodsCount, nodes, edges, smells, thresholds, sqIssues);
  }

  // If no classes/functions were detected, wrap as a main module script
  if (nodes.length === 0 && source.trim()) {
    const mainNode: AstNode = {
      id: 'main_script',
      name: 'main_script',
      type: 'Function',
      lineStart: 1,
      lineEnd: lines.length,
      linesCount: lines.length,
      complexity: (source.match(/\b(if|for|while)\b/g) || []).length + 1,
      paramCount: 0,
    };
    nodes.push(mainNode);
    evaluateMethodSmells(mainNode, smells, nodes, edges, thresholds, sqIssues);
  }
}

function parseJava(
  source: string,
  lines: string[],
  nodes: AstNode[],
  edges: AstEdge[],
  smells: CodeSmell[],
  thresholds: any,
  sqIssues: SonarQubeIssue[]
) {
  let currentClass: AstNode | null = null;
  let classMethodsCount = 0;

  const JAVA_RESERVED = new Set([
    'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default',
    'try', 'catch', 'finally', 'return', 'throw', 'new', 'class', 'interface',
    'enum', 'synchronized', 'assert', 'import', 'package'
  ]);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    const lineNum = i + 1;

    // Skip blank or comment lines
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
      continue;
    }

    // Detect Class
    const classMatch = trimmed.match(/(?:public|private|protected|abstract|final|\s)*class\s+([A-Za-z0-9_]+)(?:\s+extends\s+([A-Za-z0-9_]+))?/);
    if (classMatch) {
      const className = classMatch[1];
      const superClass = classMatch[2];

      if (currentClass) {
        finalizeClass(currentClass, classMethodsCount, nodes, edges, smells, thresholds, sqIssues);
      }

      currentClass = {
        id: `${className}_L${lineNum}`,
        name: className,
        type: 'Class',
        lineStart: lineNum,
        lineEnd: lines.length,
        methodsCount: 0,
        dependencies: superClass ? [superClass] : [],
      };
      classMethodsCount = 0;
      nodes.push(currentClass);

      if (superClass) {
        edges.push({ source: currentClass.id, target: superClass, relation: 'INHERITS' });
      }
      continue;
    }

    // Guard against control structures and statements being parsed as methods
    if (trimmed.match(/^(?:if|else|for|while|do|switch|catch|try|finally|return|throw|new|assert|import|package)\b/)) {
      continue;
    }

    // Detect Java Method with explicit modifiers/types
    const methodMatch = trimmed.match(/(?:(?:public|protected|private|static|final|abstract|synchronized|native)\s+)+[\w<>\[\],\s]+\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*(?:throws\s+[\w,\s]+)?\s*\{?/);
    if (methodMatch) {
      const methodName = methodMatch[1];
      if (JAVA_RESERVED.has(methodName)) {
        continue;
      }

      const paramsRaw = methodMatch[2].trim();
      const paramList = paramsRaw ? paramsRaw.split(',').filter(Boolean) : [];
      const paramCount = paramList.length;

      // Scan method body lines
      let braceDepth = trimmed.includes('{') ? 1 : 0;
      let endLine = lineNum;
      let complexity = 1;
      const calls: string[] = [];

      for (let j = i + 1; j < lines.length; j++) {
        const nl = lines[j];
        if (nl.includes('{')) braceDepth++;
        if (nl.includes('}')) braceDepth--;
        endLine = j + 1;

        if (nl.match(/\b(if|for|while|switch|case|catch)\b/)) {
          complexity++;
        }
        // Invoked methods whose target is known without type inference: unqualified / this.m(...) -> "m" (this file),
        // ClassName.m(...) -> "ClassName.m". Calls on variables (x.m(...), receiver type unknown) and constructors are skipped.
        const code = nl.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/\/\/.*$/, '');
        for (const m of code.matchAll(/(?<![\w$.])(?:([A-Za-z_$][\w$]*)\s*\.\s*)?([a-z_$][\w$]*)\s*\(/g)) {
          const [, qual, name] = m;
          if (JAVA_RESERVED.has(name) || (qual && JAVA_RESERVED.has(qual) && qual !== 'this')) continue;
          if (code.slice(Math.max(0, m.index! - 4), m.index!).match(/new\s$/)) continue;
          const callee = !qual || qual === 'this' ? name : /^[A-Z]/.test(qual) ? `${qual}.${name}` : null;
          if (callee && callee !== methodName && !calls.includes(callee)) calls.push(callee);
        }
        if (braceDepth <= 0 && j > i) break;
      }

      const methodLines = Math.max(1, endLine - lineNum + 1);
      const methodId = `${methodName}_L${lineNum}`;
      const methodNode: AstNode = {
        id: methodId,
        name: methodName,
        type: 'Method',
        lineStart: lineNum,
        lineEnd: endLine,
        linesCount: methodLines,
        paramCount: paramCount,
        complexity: complexity,
        calls: calls,
      };
      nodes.push(methodNode);

      if (currentClass) {
        classMethodsCount++;
        edges.push({ source: currentClass.id, target: methodId, relation: 'CONTAINS' });
      }
      // Target = callee NAME; resolved below (same file) or by graphEngine (other files).
      if (!STUDY_COMPAT) calls.forEach((callee) => edges.push({ source: methodId, target: callee, relation: 'CALLS' }));

      evaluateMethodSmells(methodNode, smells, nodes, edges, thresholds, sqIssues);

      // Advance loop index past this method's body to avoid scanning inner control flow as methods
      if (endLine > lineNum) {
        i = endLine - 1;
      }
    }
  }

  if (currentClass) {
    finalizeClass(currentClass, classMethodsCount, nodes, edges, smells, thresholds, sqIssues);
  }
}

function parseJsTs(
  source: string,
  lines: string[],
  nodes: AstNode[],
  edges: AstEdge[],
  smells: CodeSmell[],
  thresholds: any,
  sqIssues: SonarQubeIssue[]
) {
  let currentClass: AstNode | null = null;
  let classMethodsCount = 0;

  const JS_RESERVED = new Set([
    'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default',
    'try', 'catch', 'finally', 'return', 'throw', 'new', 'class', 'interface',
    'import', 'export', 'type', 'const', 'let', 'var', 'yield', 'await'
  ]);

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    const lineNum = i + 1;

    // Skip blank or comment lines
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
      continue;
    }

    // Detect Class
    const classMatch = trimmed.match(/(?:export\s+)?class\s+([A-Za-z0-9_]+)(?:\s+extends\s+([A-Za-z0-9_]+))?/);
    if (classMatch) {
      const className = classMatch[1];
      const superClass = classMatch[2];

      if (currentClass) {
        finalizeClass(currentClass, classMethodsCount, nodes, edges, smells, thresholds, sqIssues);
      }

      currentClass = {
        id: `${className}_L${lineNum}`,
        name: className,
        type: 'Class',
        lineStart: lineNum,
        lineEnd: lines.length,
        methodsCount: 0,
        dependencies: superClass ? [superClass] : [],
      };
      classMethodsCount = 0;
      nodes.push(currentClass);

      if (superClass) {
        edges.push({ source: currentClass.id, target: superClass, relation: 'INHERITS' });
      }
      continue;
    }

    // Guard against control structures
    if (trimmed.match(/^(?:if|else|for|while|do|switch|catch|try|finally|return|throw|new|import|export)\b/)) {
      continue;
    }

    // Detect Function / Method
    const funcMatch = trimmed.match(
      /(?:async\s+)?(?:function\s+([A-Za-z0-9_]+)|([A-Za-z0-9_]+)\s*=\s*(?:async\s*)?\(([^)]*)\)\s*=>|([A-Za-z0-9_]+)\s*\(([^)]*)\)\s*(?::\s*[\w<>[\]]+)?\s*\{)/
    );
    if (funcMatch) {
      const funcName = funcMatch[1] || funcMatch[2] || funcMatch[4];
      if (JS_RESERVED.has(funcName)) {
        continue;
      }

      const paramsRaw = funcMatch[3] || funcMatch[5] || '';
      const paramList = paramsRaw ? paramsRaw.split(',').filter(Boolean) : [];
      const paramCount = paramList.length;

      let braceDepth = trimmed.includes('{') ? 1 : 0;
      let endLine = lineNum;
      let complexity = 1;

      for (let j = i + 1; j < lines.length; j++) {
        const nl = lines[j];
        if (nl.includes('{')) braceDepth++;
        if (nl.includes('}')) braceDepth--;
        endLine = j + 1;

        if (nl.match(/\b(if|for|while|switch|case|catch|\?\?|\?\.|\&\&|\|\|)\b/)) {
          complexity++;
        }
        if (braceDepth <= 0 && j > i) break;
      }

      const methodLines = Math.max(1, endLine - lineNum + 1);
      const methodId = `${funcName}_L${lineNum}`;
      const methodNode: AstNode = {
        id: methodId,
        name: funcName,
        type: currentClass ? 'Method' : 'Function',
        lineStart: lineNum,
        lineEnd: endLine,
        linesCount: methodLines,
        paramCount: paramCount,
        complexity: complexity,
      };
      nodes.push(methodNode);

      if (currentClass) {
        classMethodsCount++;
        edges.push({ source: currentClass.id, target: methodId, relation: 'CONTAINS' });
      }

      evaluateMethodSmells(methodNode, smells, nodes, edges, thresholds, sqIssues);

      // Advance loop index past this method's body
      if (endLine > lineNum) {
        i = endLine - 1;
      }
    }
  }

  if (currentClass) {
    finalizeClass(currentClass, classMethodsCount, nodes, edges, smells, thresholds, sqIssues);
  }
}

function finalizeClass(
  classNode: AstNode,
  methodsCount: number,
  nodes: AstNode[],
  edges: AstEdge[],
  smells: CodeSmell[],
  thresholds: any,
  sqIssues: SonarQubeIssue[]
) {
  classNode.methodsCount = methodsCount;

  // Heuristic (regex-AST): class method count. Loosely related to Sonar 'too many methods' rules; NOT a SonarQube result.
  if (methodsCount > thresholds.maxClassMethods) {
    const smellId = `SQ_S2972_${classNode.name}_L${classNode.lineStart}`;
    const smell: CodeSmell = {
      id: smellId,
      name: 'Heuristic: Too Many Methods in Class',
      category: 'Heuristic',
      affectedNode: classNode.name,
      nodeType: 'Class',
      severity: 'MAJOR',
      description: `Class '${classNode.name}' has ${methodsCount} methods (configured threshold ${thresholds.maxClassMethods}). Possible Single Responsibility violation.`,
      lineStart: classNode.lineStart,
      lineEnd: classNode.lineEnd,
      metrics: { methodsCount, ruleId: 'MR:TOO_MANY_METHODS', debtMinutes: 30 },
      riskScore: 0.65,
      debtScore: 7,
    };
    smells.push(smell);
    nodes.push({ id: smellId, name: 'MR:TOO_MANY_METHODS', type: 'CodeSmell', lineStart: classNode.lineStart, lineEnd: classNode.lineEnd });
    edges.push({ source: smellId, target: classNode.id, relation: 'AFFECTS' });
  }

  // Map matching SonarQube issues in class range
  sqIssues.forEach((issue) => {
    if (classNode.lineStart <= issue.line && issue.line <= classNode.lineEnd) {
      const smellId = `SQ_${issue.key}_L${issue.line}`;
      if (!smells.some((s) => s.id === smellId) && !coveredByHeuristic(smells, issue)) {
        const sqSmell: CodeSmell = {
          id: smellId,
          name: `SonarQube: ${issue.rule.split(':').pop() || issue.type}`,
          category: 'SonarQube',
          affectedNode: classNode.name,
          nodeType: 'Class',
          severity: issue.severity || 'MAJOR',
          description: issue.message,
          lineStart: issue.line,
          lineEnd: issue.line,
          metrics: { ruleId: issue.rule, debtMinutes: sonarEffortMinutes(issue) },
          riskScore: 0.45,
          debtScore: 6,
        };
        smells.push(sqSmell);
        nodes.push({ id: smellId, name: sqSmell.name, type: 'CodeSmell', lineStart: issue.line, lineEnd: issue.line });
        edges.push({ source: smellId, target: classNode.id, relation: 'AFFECTS' });
      }
    }
  });
}

function evaluateMethodSmells(
  methodNode: AstNode,
  smells: CodeSmell[],
  nodes: AstNode[],
  edges: AstEdge[],
  thresholds: any,
  sqIssues: SonarQubeIssue[]
) {
  // Heuristic: method length (cf. Sonar S138). NOT a SonarQube result.
  if ((methodNode.linesCount || 0) > thresholds.maxMethodLines) {
    const smellId = `SQ_S138_${methodNode.name}_L${methodNode.lineStart}`;
    const smell: CodeSmell = {
      id: smellId,
      name: 'Heuristic: Long Method',
      category: 'Heuristic',
      affectedNode: methodNode.name,
      nodeType: 'Method',
      severity: 'MAJOR',
      description: `Method '${methodNode.name}' spans ${methodNode.linesCount} lines (configured threshold ${thresholds.maxMethodLines}). Consider Extract Method.`,
      lineStart: methodNode.lineStart,
      lineEnd: methodNode.lineEnd,
      metrics: { lines: methodNode.linesCount, ruleId: 'MR:LONG_METHOD', sonarEquivalent: 'S138', debtMinutes: 15 },
      riskScore: 0.35,
      debtScore: 6,
    };
    smells.push(smell);
    nodes.push({ id: smellId, name: 'MR:LONG_METHOD', type: 'CodeSmell', lineStart: methodNode.lineStart, lineEnd: methodNode.lineEnd });
    edges.push({ source: smellId, target: methodNode.id, relation: 'AFFECTS' });
  }

  // Heuristic: parameter count (cf. Sonar S107). NOT a SonarQube result.
  if ((methodNode.paramCount || 0) > thresholds.maxParams) {
    const smellId = `SQ_S107_${methodNode.name}_L${methodNode.lineStart}`;
    const smell: CodeSmell = {
      id: smellId,
      name: 'Heuristic: Too Many Parameters',
      category: 'Heuristic',
      affectedNode: methodNode.name,
      nodeType: 'Method',
      severity: 'MAJOR',
      description: `Method '${methodNode.name}' accepts ${methodNode.paramCount} parameters (configured threshold ${thresholds.maxParams}). Consider Introduce Parameter Object.`,
      lineStart: methodNode.lineStart,
      lineEnd: methodNode.lineEnd,
      metrics: { params: methodNode.paramCount, ruleId: 'MR:TOO_MANY_PARAMS', sonarEquivalent: 'S107', debtMinutes: 10 },
      riskScore: 0.5,
      debtScore: 6,
    };
    smells.push(smell);
    nodes.push({ id: smellId, name: 'MR:TOO_MANY_PARAMS', type: 'CodeSmell', lineStart: methodNode.lineStart, lineEnd: methodNode.lineEnd });
    edges.push({ source: smellId, target: methodNode.id, relation: 'AFFECTS' });
  }

  // Heuristic: branch-keyword count (cyclomatic approximation). This is NOT Sonar cognitive complexity (S3776).
  if ((methodNode.complexity || 1) >= thresholds.maxComplexity) {
    const smellId = `SQ_S3776_${methodNode.name}_L${methodNode.lineStart}`;
    const smell: CodeSmell = {
      id: smellId,
      name: 'Heuristic: High Branch Complexity',
      category: 'Heuristic',
      affectedNode: methodNode.name,
      nodeType: 'Method',
      severity: methodNode.complexity! >= 5 ? 'CRITICAL' : 'MAJOR',
      description: `Method '${methodNode.name}' has ${methodNode.complexity} branch points (configured threshold ${thresholds.maxComplexity}). Approximation of cyclomatic complexity.`,
      lineStart: methodNode.lineStart,
      lineEnd: methodNode.lineEnd,
      metrics: { complexity: methodNode.complexity, ruleId: 'MR:BRANCH_COMPLEXITY', debtMinutes: 20 },
      riskScore: 0.6,
      debtScore: 8,
    };
    smells.push(smell);
    nodes.push({ id: smellId, name: 'MR:BRANCH_COMPLEXITY', type: 'CodeSmell', lineStart: methodNode.lineStart, lineEnd: methodNode.lineEnd });
    edges.push({ source: smellId, target: methodNode.id, relation: 'AFFECTS' });
  }

  // Map SonarQube issues
  sqIssues.forEach((issue) => {
    if (methodNode.lineStart <= issue.line && issue.line <= methodNode.lineEnd) {
      const smellId = `SQ_${issue.key}_L${issue.line}`;
      if (!smells.some((s) => s.id === smellId) && !coveredByHeuristic(smells, issue)) {
        const sqSmell: CodeSmell = {
          id: smellId,
          name: `SonarQube: ${issue.rule.split(':').pop() || issue.type}`,
          category: 'SonarQube',
          affectedNode: methodNode.name,
          nodeType: 'Method',
          severity: issue.severity || 'MAJOR',
          description: issue.message,
          lineStart: issue.line,
          lineEnd: issue.line,
          metrics: { ruleId: issue.rule, debtMinutes: sonarEffortMinutes(issue) },
          riskScore: 0.4,
          debtScore: 6,
        };
        smells.push(sqSmell);
        nodes.push({ id: smellId, name: sqSmell.name, type: 'CodeSmell', lineStart: issue.line, lineEnd: issue.line });
        edges.push({ source: smellId, target: methodNode.id, relation: 'AFFECTS' });
      }
    }
  });
}
