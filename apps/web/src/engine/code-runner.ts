export type RunnableLanguage =
  | 'html'
  | 'css'
  | 'js'
  | 'ts'
  | 'py'
  | 'sql'
  | 'c'
  | 'cpp'
  | 'java'
  | 'go'
  | 'rust'
  | 'csharp'
  | 'php'
  | 'ruby'
  | 'bash'
  | 'lua'
  | 'swift'
  | 'r'
  | 'scala'
  | 'perl'
  | 'haskell'
  | 'zig';

export interface LanguageInfo {
  label: string;
  mode: 'preview' | 'local' | 'remote';
  codapiSandbox?: string;
  wandboxCompiler?: string;
}

export const LANGUAGE_INFO: Record<RunnableLanguage, LanguageInfo> = {
  html: { label: 'HTML', mode: 'preview' },
  css: { label: 'CSS', mode: 'preview' },
  js: { label: 'JavaScript', mode: 'local' },
  ts: {
    label: 'TypeScript',
    mode: 'remote',
    codapiSandbox: 'typescript',
    wandboxCompiler: 'typescript-5.6.2',
  },
  py: { label: 'Python', mode: 'local' },
  sql: { label: 'SQL', mode: 'local' },
  c: { label: 'C', mode: 'remote', codapiSandbox: 'gcc', wandboxCompiler: 'gcc-13.2.0-c' },
  cpp: { label: 'C++', mode: 'remote', codapiSandbox: 'g++', wandboxCompiler: 'gcc-13.2.0' },
  java: { label: 'Java', mode: 'remote', codapiSandbox: 'java', wandboxCompiler: 'openjdk-jdk-22+36' },
  go: { label: 'Go', mode: 'remote', codapiSandbox: 'go', wandboxCompiler: 'go-1.26.11' },
  rust: { label: 'Rust', mode: 'remote', codapiSandbox: 'rust', wandboxCompiler: 'rust-1.99.1' },
  csharp: { label: 'C#', mode: 'remote', codapiSandbox: 'csharp', wandboxCompiler: 'mono-6.12.0.199' },
  php: { label: 'PHP', mode: 'remote', codapiSandbox: 'php', wandboxCompiler: 'php-8.3.12' },
  ruby: { label: 'Ruby', mode: 'remote', codapiSandbox: 'ruby', wandboxCompiler: 'ruby-3.4.9' },
  bash: { label: 'Bash', mode: 'remote', codapiSandbox: 'sh', wandboxCompiler: 'bash' },
  lua: { label: 'Lua', mode: 'remote', codapiSandbox: 'lua', wandboxCompiler: 'lua-5.4.7' },
  swift: { label: 'Swift', mode: 'remote', codapiSandbox: 'swift', wandboxCompiler: 'swift-6.0.1' },
  r: { label: 'R', mode: 'remote', codapiSandbox: 'r', wandboxCompiler: 'r-4.4.1' },
  scala: { label: 'Scala', mode: 'remote', wandboxCompiler: 'scala-3.5.1' },
  perl: { label: 'Perl', mode: 'remote', wandboxCompiler: 'perl-5.42.0' },
  haskell: { label: 'Haskell', mode: 'remote', wandboxCompiler: 'ghc-9.10.1' },
  zig: { label: 'Zig', mode: 'remote', wandboxCompiler: 'zig-0.16.0' },
};

export const SUPPORTED_LANGUAGES_COUNT = Object.keys(LANGUAGE_INFO).length;

export function getLanguageInfo(lang: RunnableLanguage): LanguageInfo {
  return LANGUAGE_INFO[lang];
}

export interface CodeRunResult {
  stdout: string;
  stderr: string;
  durationMs: number;
  runtimeLabel?: string;
}

export function canRunFile(filename: string): RunnableLanguage | null {
  const lower = filename.toLowerCase();
  if (/\.(html|htm)$/.test(lower)) return 'html';
  if (/\.css$/.test(lower)) return 'css';
  if (/\.(js|mjs|cjs)$/.test(lower)) return 'js';
  if (/\.(ts|tsx)$/.test(lower)) return 'ts';
  if (/\.py$/.test(lower)) return 'py';
  if (/\.sql$/.test(lower)) return 'sql';
  if (/\.c$/.test(lower)) return 'c';
  if (/\.(cpp|cc|cxx)$/.test(lower)) return 'cpp';
  if (/\.java$/.test(lower)) return 'java';
  if (/\.go$/.test(lower)) return 'go';
  if (/\.rs$/.test(lower)) return 'rust';
  if (/\.cs$/.test(lower)) return 'csharp';
  if (/\.php$/.test(lower)) return 'php';
  if (/\.rb$/.test(lower)) return 'ruby';
  if (/\.(sh|bash)$/.test(lower)) return 'bash';
  if (/\.lua$/.test(lower)) return 'lua';
  if (/\.swift$/.test(lower)) return 'swift';
  if (/\.r$/.test(lower)) return 'r';
  if (/\.scala$/.test(lower)) return 'scala';
  if (/\.pl$/.test(lower)) return 'perl';
  if (/\.hs$/.test(lower)) return 'haskell';
  if (/\.zig$/.test(lower)) return 'zig';
  return null;
}

export function buildCssPreviewHtml(css: string): string {
  const safeCss = css.replace(/<\/style/gi, '<\\/style');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; padding: 20px; margin: 0; color: #18181b; background: #ffffff; }
    .st-wrap { max-width: 720px; margin: 0 auto; display: grid; gap: 16px; }
    ${safeCss}
  </style>
</head>
<body>
  <div class="st-wrap container">
    <header>
      <h1>CSS Live Preview</h1>
      <p>This sample layout uses your CSS rules in real time.</p>
    </header>
    <div class="card box">
      <h2>Sample Card Component</h2>
      <p>Edit the stylesheet to preview typography, spacing, colors, borders, and layout changes.</p>
      <ul>
        <li>Semantic heading &amp; paragraph elements</li>
        <li>Buttons, cards, lists, and form inputs</li>
      </ul>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
        <button class="btn primary" type="button">Primary Button</button>
        <button class="btn secondary" type="button">Secondary Button</button>
      </div>
    </div>
    <form onsubmit="return false" style="display:flex;gap:8px;align-items:center;">
      <input type="text" placeholder="Sample text input..." value="Collab" />
      <button type="submit">Submit</button>
    </form>
  </div>
</body>
</html>`;
}

function runJsInWorker(code: string): Promise<CodeRunResult> {
  return new Promise((resolve) => {
    const start = performance.now();
    const workerSource = `
      const logs = [];
      const fmt = (a) => {
        try { return typeof a === 'object' ? JSON.stringify(a, null, 2) : String(a); }
        catch { return String(a); }
      };
      console = {
        log: (...args) => logs.push(args.map(fmt).join(' ')),
        info: (...args) => logs.push(args.map(fmt).join(' ')),
        warn: (...args) => logs.push('[warn] ' + args.map(fmt).join(' ')),
        error: (...args) => logs.push('[error] ' + args.map(fmt).join(' ')),
      };
      self.onmessage = async (ev) => {
        try {
          const fn = new Function(ev.data);
          const ret = await fn();
          if (ret !== undefined) logs.push('=> ' + fmt(ret));
          self.postMessage({ stdout: logs.join('\\n'), stderr: '' });
        } catch (err) {
          self.postMessage({ stdout: logs.join('\\n'), stderr: err?.stack || String(err) });
        }
      };
    `;
    const blob = new Blob([workerSource], { type: 'application/javascript' });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);

    const timer = window.setTimeout(() => {
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve({
        stdout: '',
        stderr: 'Execution timed out after 5 seconds.',
        durationMs: Math.round(performance.now() - start),
        runtimeLabel: 'Browser Worker',
      });
    }, 5000);

    worker.onmessage = (ev) => {
      window.clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve({
        stdout: ev.data.stdout ?? '',
        stderr: ev.data.stderr ?? '',
        durationMs: Math.round(performance.now() - start),
        runtimeLabel: 'Browser Worker',
      });
    };

    worker.onerror = (err) => {
      window.clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve({
        stdout: '',
        stderr: err.message || 'Worker runtime error',
        durationMs: Math.round(performance.now() - start),
        runtimeLabel: 'Browser Worker',
      });
    };

    worker.postMessage(code);
  });
}

let pyodidePromise: Promise<any> | null = null;

async function getPyodide(): Promise<any> {
  if ((window as any).__stPyodide) return (window as any).__stPyodide;
  if (!pyodidePromise) {
    pyodidePromise = new Promise((resolve, reject) => {
      const finishInit = async () => {
        try {
          const loadPyodide = (window as any).loadPyodide;
          if (!loadPyodide) throw new Error('Pyodide loader missing');
          const py = await loadPyodide({
            indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/',
          });
          (window as any).__stPyodide = py;
          resolve(py);
        } catch (err) {
          pyodidePromise = null;
          reject(err);
        }
      };
      if ((window as any).loadPyodide) {
        void finishInit();
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js';
      script.onload = () => void finishInit();
      script.onerror = () => {
        pyodidePromise = null;
        reject(new Error('Could not load Python WebAssembly runtime (check internet connection).'));
      };
      document.head.appendChild(script);
    });
  }
  return pyodidePromise;
}

async function runPython(code: string, stdin = ''): Promise<CodeRunResult> {
  const start = performance.now();
  try {
    const py = await getPyodide();
    const out: string[] = [];
    const errOut: string[] = [];
    py.setStdout({ batched: (line: string) => out.push(line) });
    py.setStderr({ batched: (line: string) => errOut.push(line) });
    py.globals.set('__st_stdin', stdin ?? '');
    await py.runPythonAsync('import sys, io\nsys.stdin = io.StringIO(__st_stdin)');
    const res = await py.runPythonAsync(code);
    if (res !== undefined && res !== null && String(res) !== '') {
      out.push(`=> ${String(res)}`);
    }
    return {
      stdout: out.join('\n'),
      stderr: errOut.join('\n'),
      durationMs: Math.round(performance.now() - start),
      runtimeLabel: 'Browser WASM (Pyodide)',
    };
  } catch (err) {
    return {
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
      durationMs: Math.round(performance.now() - start),
      runtimeLabel: 'Browser WASM (Pyodide)',
    };
  }
}

let sqlJsPromise: Promise<any> | null = null;

async function getSqlJs(): Promise<any> {
  if (!sqlJsPromise) {
    sqlJsPromise = (async () => {
      const mod: any = await import('sql.js');
      const initSqlJs = mod.default ?? mod;
      return initSqlJs({
        locateFile: (file: string) => `https://sql.js.org/dist/${file}`,
      });
    })();
  }
  return sqlJsPromise;
}

async function runSql(code: string): Promise<CodeRunResult> {
  const start = performance.now();
  try {
    const SQL = await getSqlJs();
    const db = new SQL.Database();
    try {
      const results = db.exec(code);
      if (!results || results.length === 0) {
        return {
          stdout: 'Query executed successfully (0 rows returned).',
          stderr: '',
          durationMs: Math.round(performance.now() - start),
          runtimeLabel: 'Browser WASM (SQLite)',
        };
      }
      const formatted = results
        .map((r: { columns: string[]; values: unknown[][] }, idx: number) => {
          const header = r.columns.join(' | ');
          const sep = r.columns.map((c) => '-'.repeat(Math.max(3, c.length))).join('-+-');
          const rows = r.values.slice(0, 200).map((row) => row.map((v) => String(v ?? 'NULL')).join(' | '));
          return `Result #${idx + 1} (${r.values.length} row(s)):\n${header}\n${sep}\n${rows.join('\n')}`;
        })
        .join('\n\n');
      return {
        stdout: formatted,
        stderr: '',
        durationMs: Math.round(performance.now() - start),
        runtimeLabel: 'Browser WASM (SQLite)',
      };
    } finally {
      db.close();
    }
  } catch (err) {
    return {
      stdout: '',
      stderr: err instanceof Error ? err.message : String(err),
      durationMs: Math.round(performance.now() - start),
      runtimeLabel: 'Browser WASM (SQLite)',
    };
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 18_000
): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

async function runRemoteCode(
  lang: RunnableLanguage,
  code: string,
  stdin = ''
): Promise<CodeRunResult> {
  const start = performance.now();
  const info = getLanguageInfo(lang);
  const errors: string[] = [];

  if (stdin.trim().length === 0 && info.codapiSandbox) {
    try {
      const res = await fetchWithTimeout('https://api.codapi.org/v1/exec', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sandbox: info.codapiSandbox,
          command: 'run',
          files: { '': code },
        }),
      });
      if (res.ok) {
        const data: any = await res.json();
        const stderr = String(data?.stderr ?? '');
        if (stderr.trim().toLowerCase() !== 'unknown sandbox') {
          return {
            stdout: String(data?.stdout ?? ''),
            stderr,
            durationMs: Math.round(performance.now() - start),
            runtimeLabel: 'Codapi Sandbox',
          };
        }
        errors.push(`Codapi: unknown sandbox "${info.codapiSandbox}"`);
      } else {
        errors.push(`Codapi HTTP ${res.status}`);
      }
    } catch (err) {
      errors.push(`Codapi: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (info.wandboxCompiler) {
    try {
      const res = await fetchWithTimeout('https://wandbox.org/api/compile.json', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          compiler: info.wandboxCompiler,
          code,
          stdin,
        }),
      });
      if (res.ok) {
        const data: any = await res.json();
        const stdout = [data?.compiler_output, data?.program_output]
          .filter((s) => typeof s === 'string' && s.length > 0)
          .join('\n');
        const stderr = [data?.compiler_error, data?.program_error]
          .filter((s) => typeof s === 'string' && s.length > 0)
          .join('\n');
        return {
          stdout,
          stderr,
          durationMs: Math.round(performance.now() - start),
          runtimeLabel: 'Wandbox Compiler',
        };
      }
      errors.push(`Wandbox HTTP ${res.status}`);
    } catch (err) {
      errors.push(`Wandbox: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    stdout: '',
    stderr: `Could not execute ${info.label} code right now (${errors.join('; ') || 'network or sandbox unavailable'}).`,
    durationMs: Math.round(performance.now() - start),
    runtimeLabel: 'Remote Runner Unavailable',
  };
}

export async function runCodeInBrowser(
  lang: RunnableLanguage,
  code: string,
  stdin = ''
): Promise<CodeRunResult> {
  if (lang === 'html' || lang === 'css') {
    return {
      stdout: 'Rendered in live sandboxed preview above.',
      stderr: '',
      durationMs: 0,
      runtimeLabel: 'Browser Live Preview',
    };
  }
  if (lang === 'js') return runJsInWorker(code);
  if (lang === 'py') return runPython(code, stdin);
  if (lang === 'sql') return runSql(code);
  return runRemoteCode(lang, code, stdin);
}
