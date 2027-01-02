import { useEffect, useState } from 'react';

interface RichMathTextProps {
  text: string;
  className?: string;
}

interface MathSegment {
  type: 'text' | 'inline' | 'block';
  value: string;
}

function splitMathSegments(input: string): MathSegment[] {
  const segments: MathSegment[] = [];
  // Avoid matching plain currency amounts like "$15 and $20" or escaped "\$"
  const regex = /\$\$([\s\S]+?)\$\$|(?<!\\)\$(?!\s)(?![0-9]+(?:\.[0-9]+)?(?:\s|[.,;!?)]|$))([^$\n]+?)(?<!\s)(?<!\\)\$/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(input)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ type: 'text', value: input.slice(lastIndex, match.index) });
    }
    if (match[1] !== undefined) {
      segments.push({ type: 'block', value: match[1].trim() });
    } else if (match[2] !== undefined) {
      segments.push({ type: 'inline', value: match[2].trim() });
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < input.length) {
    segments.push({ type: 'text', value: input.slice(lastIndex) });
  }
  return segments;
}

export default function RichMathText({ text, className = '' }: RichMathTextProps) {
  const hasMath = text.includes('$');
  const [katexMod, setKatexMod] = useState<typeof import('katex').default | null>(null);

  useEffect(() => {
    if (!hasMath || katexMod) return;
    let cancelled = false;
    (async () => {
      try {
        const [katexImport] = await Promise.all([
          import('katex'),
          import('katex/dist/katex.min.css'),
        ]);
        if (!cancelled) setKatexMod(() => katexImport.default);
      } catch {
        // Fallback cleanly to plain text
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [hasMath, katexMod]);

  if (!hasMath || !katexMod) {
    return <span className={`whitespace-pre-wrap ${className}`}>{text}</span>;
  }

  const segments = splitMathSegments(text);
  return (
    <span className={`whitespace-pre-wrap ${className}`}>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') return <span key={idx}>{seg.value}</span>;
        try {
          const html = katexMod.renderToString(seg.value, {
            displayMode: seg.type === 'block',
            throwOnError: false,
            strict: false,
          });
          return (
            <span
              key={idx}
              className={seg.type === 'block' ? 'my-1.5 block overflow-x-auto' : 'inline-block align-middle'}
              dangerouslySetInnerHTML={{ __html: html }}
            />
          );
        } catch {
          return <span key={idx}>{seg.value}</span>;
        }
      })}
    </span>
  );
}
