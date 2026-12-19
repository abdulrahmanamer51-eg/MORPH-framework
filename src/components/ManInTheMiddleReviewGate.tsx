import React, { useState } from 'react';
import {
  UserCheck,
  ShieldCheck,
  AlertTriangle,
  CheckCircle2,
  GitPullRequest,
  GitBranch,
  Sliders,
  Sparkles,
  Zap,
  ArrowRight,
  RefreshCw,
  Code2,
  Lock,
  ThumbsUp,
  ThumbsDown,
  FileCheck,
  HelpCircle,
  Eye,
  History,
} from 'lucide-react';
import confetti from 'canvas-confetti';

interface ParetoCandidate {
  id: string;
  name: string;
  strategy: 'Balanced (Recommended)' | 'Aggressive Debt Reduction' | 'Minimal Churn (Conservative)';
  f1TdrPct: number; // Objective 1: Technical Debt Ratio
  f2Complexity: number; // Objective 2: Cyclomatic Complexity
  f3CodeChurnPct: number; // Objective 3: Code Churn
  compileStatus: 'PASS' | 'FAIL';
  testPassRatePct: number; // Constraint: >= 100%
  smellsFixedCount: number;
  smellsRetainedCount: number;
  linesModified: number;
  totalLines: number;
  codeSnippetBefore: string;
  codeSnippetAfter: string;
  explanation: string;
}

const SAMPLE_PARETO_CANDIDATES: ParetoCandidate[] = [
  {
    id: 'pareto-sol-1',
    name: 'Pareto Candidate #1 (Rank 1 - Balanced Trade-off)',
    strategy: 'Balanced (Recommended)',
    f1TdrPct: 2.1,
    f2Complexity: 7,
    f3CodeChurnPct: 14.2,
    compileStatus: 'PASS',
    testPassRatePct: 100.0,
    smellsFixedCount: 5,
    smellsRetainedCount: 0,
    linesModified: 28,
    totalLines: 195,
    explanation:
      'Extracts nested switch-case into helper method, decomposes high-complexity parser loop, and replaces raw type castings. Preserves all invariants.',
    codeSnippetBefore: `// BEFORE Refactoring (Cyclomatic Complexity: 28, TDR: 18.5%)
public class OrderProcessor {
    public void processOrder(Order order, PaymentGateway gateway) {
        if (order != null) {
            if (order.getItems() != null && order.getItems().size() > 0) {
                double sum = 0.0;
                for (Item item : order.getItems()) {
                    if (item.getPrice() > 0) {
                        sum += item.getPrice() * item.getQuantity();
                        if (item.isTaxable()) {
                            sum += item.getPrice() * 0.15;
                        }
                    }
                }
                if (order.getCustomer().isVip()) {
                    sum *= 0.90;
                }
                gateway.charge(order.getCustomer().getId(), sum);
            }
        }
    }
}`,
    codeSnippetAfter: `// AFTER Refactoring (Cyclomatic Complexity: 7, TDR: 2.1% - Verified Non-dominated)
public class OrderProcessor {
    public void processOrder(Order order, PaymentGateway gateway) {
        if (!isValidOrder(order)) return;
        
        double totalAmount = calculateOrderTotal(order);
        gateway.charge(order.getCustomer().getId(), totalAmount);
    }

    private boolean isValidOrder(Order order) {
        return order != null && order.getItems() != null && !order.getItems().isEmpty();
    }

    private double calculateOrderTotal(Order order) {
        double subtotal = order.getItems().stream()
            .filter(item -> item.getPrice() > 0)
            .mapToDouble(this::computeItemTotal)
            .sum();
            
        return order.getCustomer().isVip() ? subtotal * 0.90 : subtotal;
    }

    private double computeItemTotal(Item item) {
        double base = item.getPrice() * item.getQuantity();
        return item.isTaxable() ? base + (item.getPrice() * 0.15) : base;
    }
}`,
  },
  {
    id: 'pareto-sol-2',
    name: 'Pareto Candidate #2 (Extreme Debt Elimination)',
    strategy: 'Aggressive Debt Reduction',
    f1TdrPct: 1.4,
    f2Complexity: 5,
    f3CodeChurnPct: 29.5,
    compileStatus: 'PASS',
    testPassRatePct: 100.0,
    smellsFixedCount: 6,
    smellsRetainedCount: 0,
    linesModified: 58,
    totalLines: 195,
    explanation:
      'Introduces dedicated OrderCalculator strategy pattern class and record encapsulation. Minimizes TDR to 1.4% but increases code churn across 58 lines.',
    codeSnippetBefore: `// Nested order processing logic with cognitive debt...`,
    codeSnippetAfter: `// Encapsulated strategy decomposition with Strategy and Record classes...`,
  },
  {
    id: 'pareto-sol-3',
    name: 'Pareto Candidate #3 (Minimal Code Churn)',
    strategy: 'Minimal Churn (Conservative)',
    f1TdrPct: 4.8,
    f2Complexity: 11,
    f3CodeChurnPct: 7.1,
    compileStatus: 'PASS',
    testPassRatePct: 100.0,
    smellsFixedCount: 3,
    smellsRetainedCount: 2,
    linesModified: 14,
    totalLines: 195,
    explanation:
      'Applies guard-clause returns only without extracting child methods. Keeps churn down to 7.1% while fixing the critical complexity spike.',
    codeSnippetBefore: `// High nested if-statements...`,
    codeSnippetAfter: `// Early guard returns flattening the method body with minimal diff footprint...`,
  },
];

interface ManInTheMiddleReviewGateProps {
  initialBranch?: string;
  onDecisionSubmitted?: (approved: boolean, candidateId: string, notes: string) => void;
}

export const ManInTheMiddleReviewGate: React.FC<ManInTheMiddleReviewGateProps> = ({
  initialBranch = 'main',
  onDecisionSubmitted,
}) => {
  const [candidates] = useState<ParetoCandidate[]>(SAMPLE_PARETO_CANDIDATES);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string>(SAMPLE_PARETO_CANDIDATES[0].id);
  const [humanDecision, setHumanDecision] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'MODIFIED'>('PENDING');
  const [reviewerNotes, setReviewerNotes] = useState<string>('');
  const [targetBranch, setTargetBranch] = useState<string>('feature/sonar-refactored-ast');

  // Human Likert review scores (RQ5 telemetry)
  const [likertScores, setLikertScores] = useState({
    readability: 5,
    cleanCode: 5,
    maintainability: 5,
    willingnessToMerge: 5,
  });

  const activeCandidate = candidates.find((c) => c.id === selectedCandidateId) || candidates[0];

  const handleApprove = () => {
    setHumanDecision('APPROVED');
    try {
      confetti({ particleCount: 70, spread: 70, origin: { y: 0.7 } });
    } catch {}
    if (onDecisionSubmitted) {
      onDecisionSubmitted(true, activeCandidate.id, reviewerNotes);
    }
  };

  const handleReject = () => {
    setHumanDecision('REJECTED');
    if (onDecisionSubmitted) {
      onDecisionSubmitted(false, activeCandidate.id, reviewerNotes);
    }
  };

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-xl space-y-0">
      {/* Header Banner */}
      <div className="p-5 bg-gradient-to-r from-slate-950 via-slate-900 to-indigo-950/60 border-b border-slate-800 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="p-2.5 rounded-xl bg-amber-500/20 border border-amber-500/40 text-amber-300">
            <UserCheck className="h-6 w-6" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h3 className="text-base font-bold text-white tracking-wide">
                Man-in-the-Middle (Human-in-the-Loop) Arbitration Gate
              </h3>
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-500/20 text-amber-300 border border-amber-500/30">
                Phase 4 Post-Pareto Verification
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              ILLUSTRATIVE MOCK-UP: the candidates and metrics in this panel are static examples, not results of this session.
            </p>
          </div>
        </div>

        {/* Status Badge */}
        <div className="flex items-center space-x-2">
          {humanDecision === 'PENDING' && (
            <span className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs font-semibold animate-pulse">
              <History className="h-3.5 w-3.5" />
              <span>Awaiting Developer Sign-off</span>
            </span>
          )}
          {humanDecision === 'APPROVED' && (
            <span className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-semibold">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Approved & Authorized for Merge</span>
            </span>
          )}
          {humanDecision === 'REJECTED' && (
            <span className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-500/20 border border-rose-500/40 text-rose-300 text-xs font-semibold">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>Vetoed / Sent Back to Optimizer</span>
            </span>
          )}
        </div>
      </div>

      {/* Architectural Context Explainer */}
      <div className="px-5 py-3 bg-slate-950/80 border-b border-slate-800/80 flex items-center justify-between text-xs text-slate-400">
        <div className="flex items-center space-x-2">
          <ShieldCheck className="h-4 w-4 text-indigo-400 shrink-0" />
          <span>
            <strong>Architectural Integration:</strong> In accordance with Figure 7 of Amer & Salem (2026), this gate provides human oversight preventing unreviewed AI commits into production.
          </span>
        </div>
        <div className="flex items-center space-x-2 font-mono text-[11px] text-slate-400">
          <GitBranch className="h-3.5 w-3.5 text-cyan-400" />
          <span>Merge Target: <span className="text-slate-200">{targetBranch}</span></span>
        </div>
      </div>

      <div className="p-5 space-y-5">
        {/* Candidate Selector Bar */}
        <div>
          <label className="text-xs font-bold text-slate-300 block mb-2 uppercase tracking-wider">
            Select Pareto-Optimal Candidate to Inspect & Arbitrate:
          </label>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {candidates.map((candidate) => {
              const isSelected = candidate.id === selectedCandidateId;
              return (
                <button
                  key={candidate.id}
                  onClick={() => setSelectedCandidateId(candidate.id)}
                  className={`p-3 rounded-xl border text-left transition-all ${
                    isSelected
                      ? 'bg-indigo-950/70 border-indigo-500 shadow-md ring-1 ring-indigo-500/40'
                      : 'bg-slate-950/70 border-slate-800 hover:border-slate-700 hover:bg-slate-850'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="text-[11px] font-bold text-slate-200 truncate">{candidate.strategy}</span>
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                      TDR {candidate.f1TdrPct}%
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 text-[10px] text-slate-400 font-mono mt-2">
                    <div>
                      <span className="block text-slate-400">CC:</span>
                      <span className="text-emerald-400 font-bold">{candidate.f2Complexity}</span>
                    </div>
                    <div>
                      <span className="block text-slate-400">Churn:</span>
                      <span className="text-indigo-300 font-bold">{candidate.f3CodeChurnPct}%</span>
                    </div>
                    <div>
                      <span className="block text-slate-400">Tests:</span>
                      <span className="text-emerald-400 font-bold">{candidate.testPassRatePct}%</span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* 3-Objective Pareto Fitness Display & Constraints */}
        <div className="p-4 bg-slate-950 border border-slate-800 rounded-xl space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-slate-200 uppercase tracking-wide flex items-center gap-1.5">
              <Sliders className="h-4 w-4 text-indigo-400" />
              <span>Multi-Objective Fitness & Safety Constraints Formulation</span>
            </span>
            <span className="text-[11px] font-mono text-emerald-400 flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>CompileStatus == PASS ∧ TestPassRate == 100%</span>
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 rounded-lg bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400 block font-mono">Objective 1: min f1(x)</span>
              <span className="text-xs font-semibold text-slate-300 block">Technical Debt Ratio</span>
              <div className="text-lg font-bold text-indigo-300 mt-0.5">{activeCandidate.f1TdrPct}%</div>
              <span className="text-[10px] text-emerald-400">Reduced from 18.5%</span>
            </div>

            <div className="p-3 rounded-lg bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400 block font-mono">Objective 2: min f2(x)</span>
              <span className="text-xs font-semibold text-slate-300 block">Cyclomatic Complexity</span>
              <div className="text-lg font-bold text-cyan-300 mt-0.5">{activeCandidate.f2Complexity}</div>
              <span className="text-[10px] text-emerald-400">Reduced from 28</span>
            </div>

            <div className="p-3 rounded-lg bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400 block font-mono">Objective 3: min f3(x)</span>
              <span className="text-xs font-semibold text-slate-300 block">Code Churn</span>
              <div className="text-lg font-bold text-amber-300 mt-0.5">{activeCandidate.f3CodeChurnPct}%</div>
              <span className="text-[10px] text-slate-400">{activeCandidate.linesModified} / {activeCandidate.totalLines} lines</span>
            </div>

            <div className="p-3 rounded-lg bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-400 block font-mono">Safety Constraint</span>
              <span className="text-xs font-semibold text-slate-300 block">Defects4J Test Pass</span>
              <div className="text-lg font-bold text-emerald-400 mt-0.5">{activeCandidate.testPassRatePct}%</div>
              <span className="text-[10px] text-amber-400">example value</span>
            </div>
          </div>
        </div>

        {/* Code Diff & AST Explanation */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-slate-200 flex items-center gap-1.5">
              <Code2 className="h-4 w-4 text-cyan-400" />
              <span>AST Syntactic Transformation & Invariant Audit:</span>
            </span>
            <span className="text-[11px] text-slate-400">{activeCandidate.explanation}</span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 font-mono text-xs">
            <div className="p-3 rounded-lg bg-rose-950/20 border border-rose-900/40 text-slate-300 space-y-1">
              <div className="text-[11px] font-bold text-rose-400 mb-1 flex items-center justify-between">
                <span>BEFORE (Original Code with Smells):</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-900/50 text-rose-300">SonarQube Flagged</span>
              </div>
              <pre className="overflow-x-auto text-[11px] leading-relaxed text-slate-300">
                {activeCandidate.codeSnippetBefore}
              </pre>
            </div>

            <div className="p-3 rounded-lg bg-emerald-950/20 border border-emerald-900/40 text-slate-300 space-y-1">
              <div className="text-[11px] font-bold text-emerald-400 mb-1 flex items-center justify-between">
                <span>AFTER (Pareto Candidate Solution):</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-900/50 text-emerald-300">NSGA-III Selected</span>
              </div>
              <pre className="overflow-x-auto text-[11px] leading-relaxed text-slate-200">
                {activeCandidate.codeSnippetAfter}
              </pre>
            </div>
          </div>
        </div>

        {/* Human Developer Likert Evaluation (Feeds RQ5 Telemetry) */}
        <div className="p-4 bg-slate-950 border border-slate-800 rounded-xl space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <FileCheck className="h-4 w-4 text-amber-400" />
              <h4 className="text-xs font-bold text-slate-200 uppercase tracking-wide">
                RQ5 Developer Acceptability Scoring (5-point Likert Scale)
              </h4>
            </div>
            <span className="text-[11px] text-slate-400">
              Evaluated by human engineer before repository merge sign-off
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="text-slate-400 block text-[11px] mb-1">
                Readability & Naturalness: <strong>{likertScores.readability}/5</strong>
              </label>
              <input
                type="range"
                min={1}
                max={5}
                value={likertScores.readability}
                onChange={(e) => setLikertScores({ ...likertScores, readability: Number(e.target.value) })}
                className="w-full accent-indigo-500"
              />
            </div>
            <div>
              <label className="text-slate-400 block text-[11px] mb-1">
                Clean Code Adherence: <strong>{likertScores.cleanCode}/5</strong>
              </label>
              <input
                type="range"
                min={1}
                max={5}
                value={likertScores.cleanCode}
                onChange={(e) => setLikertScores({ ...likertScores, cleanCode: Number(e.target.value) })}
                className="w-full accent-indigo-500"
              />
            </div>
            <div>
              <label className="text-slate-400 block text-[11px] mb-1">
                Maintainability: <strong>{likertScores.maintainability}/5</strong>
              </label>
              <input
                type="range"
                min={1}
                max={5}
                value={likertScores.maintainability}
                onChange={(e) => setLikertScores({ ...likertScores, maintainability: Number(e.target.value) })}
                className="w-full accent-indigo-500"
              />
            </div>
            <div>
              <label className="text-slate-400 block text-[11px] mb-1">
                Willingness to Merge PR: <strong>{likertScores.willingnessToMerge}/5</strong>
              </label>
              <input
                type="range"
                min={1}
                max={5}
                value={likertScores.willingnessToMerge}
                onChange={(e) => setLikertScores({ ...likertScores, willingnessToMerge: Number(e.target.value) })}
                className="w-full accent-emerald-500"
              />
            </div>
          </div>

          <div>
            <label className="text-[11px] text-slate-400 block mb-1">
              Reviewer Arbitration Notes / Audit Trace:
            </label>
            <input
              type="text"
              value={reviewerNotes}
              onChange={(e) => setReviewerNotes(e.target.value)}
              placeholder="e.g., Verified Stream API equivalent logic. Safe to merge into release branch."
              className="w-full bg-slate-900 border border-slate-800 rounded px-3 py-1.5 text-xs text-slate-200 focus:outline-none focus:ring-1 focus:ring-indigo-500"
            />
          </div>
        </div>

        {/* Human Arbitration Action Buttons */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <div className="flex items-center space-x-2 text-xs text-slate-400">
            <Lock className="h-3.5 w-3.5 text-emerald-400" />
            <span>Cryptographically verifiable AST signature verified across 0 regression tests</span>
          </div>

          <div className="flex items-center space-x-3">
            <button
              onClick={handleReject}
              disabled={humanDecision === 'REJECTED'}
              className="px-4 py-2 rounded-lg bg-rose-950/80 hover:bg-rose-900 border border-rose-800 text-rose-200 text-xs font-bold flex items-center gap-1.5 transition-all shadow-sm"
            >
              <ThumbsDown className="h-4 w-4" />
              <span>Veto / Reject Candidate</span>
            </button>

            <button
              onClick={handleApprove}
              disabled={humanDecision === 'APPROVED'}
              className="px-5 py-2 rounded-lg bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold flex items-center gap-1.5 transition-all shadow-md shadow-emerald-900/30"
            >
              <ThumbsUp className="h-4 w-4" />
              <span>Approve & Authorize Merge Commit</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
