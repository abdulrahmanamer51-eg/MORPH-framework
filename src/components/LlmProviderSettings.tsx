import React, { useState, useEffect } from 'react';
import { LlmProvider, OllamaConfig } from '../types';
import { Bot, Sparkles, Cpu, CheckCircle2, AlertCircle, RefreshCw, Terminal, Globe, HelpCircle } from 'lucide-react';

interface LlmProviderSettingsProps {
  provider: LlmProvider;
  onProviderChange: (provider: LlmProvider) => void;
  ollamaConfig: OllamaConfig;
  onOllamaConfigChange: (config: OllamaConfig) => void;
}

export const LlmProviderSettings: React.FC<LlmProviderSettingsProps> = ({
  provider,
  onProviderChange,
  ollamaConfig,
  onOllamaConfigChange,
}) => {
  const [isChecking, setIsChecking] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<'idle' | 'connected' | 'disconnected'>('idle');
  const [availableModels, setAvailableModels] = useState<string[]>([
    'qwen2.5-coder:7b',
    'llama3:latest',
    'llama3.1:latest',
    'llama3.2:3b',
    'codellama:latest',
    'deepseek-coder:6.7b',
    'mistral:latest',
  ]);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [showSetupHelp, setShowSetupHelp] = useState(false);

  const checkOllama = async (urlToTest?: string) => {
    setIsChecking(true);
    setStatusMessage('');
    const targetUrl = urlToTest || ollamaConfig.baseUrl || 'http://localhost:11434';

    // 1. First try direct browser fetch (works if running locally or CORS enabled)
    try {
      const cleanTarget = targetUrl.replace(/\/$/, '');
      const clientResp = await fetch(`${cleanTarget}/api/tags`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
      });
      if (clientResp.ok) {
        const data = await clientResp.json();
        const models = (data.models || []).map((m: any) => m.name || m.model);
        setConnectionStatus('connected');
        setStatusMessage(`Connected directly to local Ollama at ${cleanTarget}`);
        if (models.length > 0) {
          setAvailableModels(models);
          if (!models.includes(ollamaConfig.model)) {
            onOllamaConfigChange({ ...ollamaConfig, model: models[0] });
          }
        }
        setIsChecking(false);
        return;
      }
    } catch (clientErr) {
      // Browser direct fetch failed (e.g. Mixed Content HTTPS->HTTP or CORS), continue to server check
    }

    // 2. Try server-side proxy
    try {
      const resp = await fetch('/api/ollama/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: targetUrl }),
      });
      const data = await resp.json();

      if (data.connected) {
        setConnectionStatus('connected');
        setStatusMessage(`Connected to Ollama via proxy at ${data.url}`);
        if (data.models && data.models.length > 0) {
          setAvailableModels(data.models);
          if (!data.models.includes(ollamaConfig.model)) {
            onOllamaConfigChange({ ...ollamaConfig, model: data.models[0] });
          }
        }
      } else {
        setConnectionStatus('disconnected');
        setStatusMessage(data.error || 'Could not reach Ollama server.');
      }
    } catch (err: any) {
      setConnectionStatus('disconnected');
      setStatusMessage('Network timeout testing Ollama connection.');
    } finally {
      setIsChecking(false);
    }
  };

  useEffect(() => {
    if (provider === 'ollama') {
      checkOllama();
    }
  }, [provider]);

  return (
    <div id="llm-provider-panel" className="bg-slate-900/90 border border-slate-800 rounded-xl p-4 shadow-lg backdrop-blur-sm">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        {/* Title & Provider Tabs */}
        <div className="flex items-center gap-3">
          <div className="p-2 rounded-lg bg-indigo-950 border border-indigo-800/80 text-indigo-400">
            <Bot className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-white tracking-wide">Phase 3: LLM Candidate Generator</h2>
              <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
                Graph RAG Context Ingestion
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Select your inference backend to synthesize AST refactorings
            </p>
          </div>
        </div>

        {/* Provider Switcher */}
        <div className="flex items-center bg-slate-950/80 p-1 rounded-lg border border-slate-800 self-start lg:self-auto">
          <button
            id="provider-select-ollama"
            onClick={() => onProviderChange('ollama')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
              provider === 'ollama'
                ? 'bg-gradient-to-r from-emerald-600 to-teal-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
            }`}
          >
            <span className="text-sm">🦙</span>
            <span>Ollama (Local)</span>
          </button>

          <button
            id="provider-select-gemini"
            onClick={() => onProviderChange('gemini')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
              provider === 'gemini'
                ? 'bg-gradient-to-r from-indigo-600 to-violet-600 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5 text-cyan-300" />
            <span>Gemini 3.7</span>
          </button>

          <button
            id="provider-select-heuristic"
            onClick={() => onProviderChange('heuristic')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
              provider === 'heuristic'
                ? 'bg-slate-700 text-white shadow-sm'
                : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
            }`}
          >
            <Cpu className="h-3.5 w-3.5 text-amber-400" />
            <span>Rule Synthesizer</span>
          </button>
        </div>
      </div>

      {/* Ollama Configuration Sub-Bar */}
      {provider === 'ollama' && (
        <div className="mt-3 pt-3 border-t border-slate-800/80 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
          {/* Base URL Input */}
          <div className="md:col-span-4 flex items-center space-x-2">
            <span className="text-xs text-slate-400 whitespace-nowrap font-medium">Host:</span>
            <div className="relative flex-1">
              <input
                id="input-ollama-baseurl"
                type="text"
                value={ollamaConfig.baseUrl}
                onChange={(e) => onOllamaConfigChange({ ...ollamaConfig, baseUrl: e.target.value })}
                placeholder="http://localhost:11434"
                className="w-full bg-slate-950 text-xs text-slate-200 rounded-lg px-2.5 py-1.5 border border-slate-700 focus:outline-none focus:ring-1 focus:ring-emerald-500 font-mono"
              />
            </div>
          </div>

          {/* Model Selector & Custom Input */}
          <div className="md:col-span-4 flex items-center space-x-2">
            <span className="text-xs text-slate-400 whitespace-nowrap font-medium">Model:</span>
            <select
              id="select-ollama-model"
              value={ollamaConfig.model}
              onChange={(e) => onOllamaConfigChange({ ...ollamaConfig, model: e.target.value })}
              className="w-full bg-slate-950 text-xs text-emerald-300 rounded-lg px-2.5 py-1.5 border border-slate-700 focus:outline-none focus:ring-1 focus:ring-emerald-500 font-mono font-medium"
            >
              {availableModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>

          {/* Ping Button & Status Indicator */}
          <div className="md:col-span-4 flex items-center justify-between md:justify-end gap-2">
            <button
              id="btn-test-ollama-ping"
              onClick={() => checkOllama(ollamaConfig.baseUrl)}
              disabled={isChecking}
              className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors"
            >
              <RefreshCw className={`h-3 w-3 ${isChecking ? 'animate-spin text-emerald-400' : ''}`} />
              <span>Ping Host</span>
            </button>

            {connectionStatus === 'connected' ? (
              <span className="flex items-center gap-1 text-[11px] text-emerald-400 bg-emerald-950/60 border border-emerald-800/80 px-2 py-1 rounded-md">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Ready</span>
              </span>
            ) : connectionStatus === 'disconnected' ? (
              <button
                onClick={() => setShowSetupHelp(!showSetupHelp)}
                className="flex items-center gap-1 text-[11px] text-amber-400 bg-amber-950/60 border border-amber-800/80 px-2 py-1 rounded-md hover:bg-amber-900/60"
              >
                <AlertCircle className="h-3.5 w-3.5" />
                <span>Local Bridge Active</span>
              </button>
            ) : (
              <span className="text-[11px] text-slate-500">Checking...</span>
            )}

            <button
              id="btn-ollama-help-toggle"
              onClick={() => setShowSetupHelp(!showSetupHelp)}
              title="Ollama Setup Guide"
              className="p-1 text-slate-400 hover:text-slate-200 hover:bg-slate-800 rounded"
            >
              <HelpCircle className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Ollama Local Integration Tips */}
      {provider === 'ollama' && showSetupHelp && (
        <div className="mt-3 p-4 bg-slate-950 rounded-lg border border-slate-800 text-xs text-slate-300 space-y-3">
          <div className="flex items-center justify-between text-emerald-400 font-semibold border-b border-slate-800 pb-2">
            <span className="flex items-center gap-1.5 text-sm">
              <Terminal className="h-4 w-4" />
              Why Ollama shows disconnected in Cloud Preview & How to Connect
            </span>
            <button onClick={() => setShowSetupHelp(false)} className="text-slate-500 hover:text-white text-xs px-1.5 py-0.5 rounded hover:bg-slate-800">
              ✕
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="bg-slate-900/90 p-3 rounded-lg border border-slate-800 space-y-1.5">
              <div className="font-semibold text-emerald-400 flex items-center gap-1">
                <span>Option 1: Run Locally (Fastest)</span>
              </div>
              <p className="text-slate-400 text-[11px] leading-relaxed">
                When you run the project on your machine, both the app and Ollama share your local network:
              </p>
              <div className="bg-black/70 p-1.5 rounded font-mono text-[11px] text-emerald-300">
                npm run dev
              </div>
            </div>

            <div className="bg-slate-900/90 p-3 rounded-lg border border-slate-800 space-y-1.5">
              <div className="font-semibold text-cyan-400 flex items-center gap-1">
                <span>Option 2: Streamlit + Python</span>
              </div>
              <p className="text-slate-400 text-[11px] leading-relaxed">
                Run the exported Optuna + PyMoo script directly with your local Ollama instance:
              </p>
              <div className="bg-black/70 p-1.5 rounded font-mono text-[11px] text-cyan-300">
                streamlit run app_optuna_refactor.py
              </div>
            </div>

            <div className="bg-slate-900/90 p-3 rounded-lg border border-slate-800 space-y-1.5">
              <div className="font-semibold text-amber-400 flex items-center gap-1">
                <span>Option 3: Cloud Preview Tunnel</span>
              </div>
              <p className="text-slate-400 text-[11px] leading-relaxed">
                To connect from this cloud preview, expose Ollama via an HTTPS tunnel:
              </p>
              <div className="bg-black/70 p-1.5 rounded font-mono text-[11px] text-amber-300">
                ngrok http 11434
              </div>
              <p className="text-[10px] text-slate-500">Paste the generated https:// URL into the Host field above.</p>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
            <span>
              💡 <strong>Automatic fallback active:</strong> Even if Ollama is not connected, the app synthesizes refactorings using the built-in Graph RAG AST engine.
            </span>
          </div>
        </div>
      )}
    </div>
  );
};
