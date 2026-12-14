import { isSaebApplicableDiscipline } from './sharedCurriculumUtils';
import type { CurriculumPedagogicalBlock, GradeCurriculumEntry } from '../types';
import { matchesAcademicYear } from '../lib/academicYearState';

export { isSaebApplicableDiscipline };

export type BimesterCode = '1B' | '2B' | '3B' | '4B';

export type PdfPageSection =
  | 'cover_or_meta'
  | 'ae_overview'
  | 'ae_detail'
  | 'escopo'
  | 'prova_paulista'
  | 'saresp_saeb'
  | 'other';

export interface PdfTextToken {
  str: string;
  x: number;
  y: number;
  width: number;
}

export interface IndexedPdfPage {
  pageNumber: number;
  pageWidth: number;
  pageHeight: number;
  section: PdfPageSection;
  anoSerie: string | null;
  bimestres: BimesterCode[];
  aeCode: string | null;
  text: string;
  tokens: PdfTextToken[];
}

export interface CurriculumPdfSliceSummary {
  key: string;
  anoSerie: string;
  bimestre: BimesterCode;
  pageCount: number;
  aePages: number;
  escopoPages: number;
  provaPaulistaPages: number;
  /** Retrocompatibilidade */
  matrizPages: number;
  sarespSaebPages?: number;
  estimatedChars: number;
}

export interface IndexedCurriculumPdf {
  fileName: string;
  totalPages: number;
  totalChars: number;
  isScanned: boolean;
  componenteCurricular: string;
  anoLetivo: number | null;
  etapa: string;
  pages: IndexedPdfPage[];
  slices: CurriculumPdfSliceSummary[];
  indexedAtMs: number;
  parseDurationMs: number;
}

export interface NativeExtractedSkill {
  codigo: string;
  descricao: string;
  apoioInstrumental?: boolean;
  focoSaresp?: boolean;
  descritorSaresp?: string;
  focoSaeb?: boolean;
  descritorSaeb?: string;
  focoProvaPaulista?: boolean;
  descritorProvaPaulista?: string;
}

export interface NativeExtractedLesson {
  numero: string;
  titulo: string;
  conteudo: string;
  objetivos: string;
  habilidadePaulista: string;
  cobrancaSaresp: boolean;
  descritorSaresp: string;
  cobrancaSaeb: boolean;
  descritorSaeb: string;
  cobrancaProvaPaulista: boolean;
  descritorProvaPaulista: string;
  recursosSugeridos: string;
  livroEstudanteRef: string;
}

export interface NativeCurriculumExtractionResult {
  anoLetivo: number;
  bimestre: BimesterCode;
  anoSerie: string;
  componenteCurricular: string;
  aprendizagensEssenciais: NativeExtractedSkill[];
  habilidadesPrevias: NativeExtractedSkill[];
  habilidadesCurriculoPaulista: NativeExtractedSkill[];
  temasBimestre: string[];
  aulas: NativeExtractedLesson[];
  warnings: string[];
  extractionEngine: 'native_pdf_parser';
  matchedPages: number;
}

// isSaebApplicableDiscipline re-exportada de ./sharedCurriculumUtils no topo.

const KNOWN_DISCIPLINES = [
  'Língua Portuguesa',
  'Matemática',
  'História',
  'Geografia',
  'Ciências',
  'Língua Inglesa',
  'Inglês',
  'Arte',
  'Educação Física',
  'Biologia',
  'Física',
  'Química',
  'Filosofia',
  'Sociologia',
  'Projeto de Vida',
  'Tecnologia e Inovação',
  'Educação Financeira',
  'Redação e Leitura',
];

const SERIES_SORT_ORDER: Record<string, number> = {
  '1º Ano': 1,
  '2º Ano': 2,
  '3º Ano': 3,
  '4º Ano': 4,
  '5º Ano': 5,
  '6º Ano': 6,
  '7º Ano': 7,
  '8º Ano': 8,
  '9º Ano': 9,
  '1ª Série EM': 10,
  '2ª Série EM': 11,
  '3ª Série EM': 12,
};

const BIM_ORDER: Record<BimesterCode, number> = {
  '1B': 1,
  '2B': 2,
  '3B': 3,
  '4B': 4,
};

const SKILL_CODE_RX = /\b(?:EF\d{2}[A-Z]{2}\d+[A-Z]?|EM13[A-Z]{2,4}\d+[A-Z]?)\b/g;

function stripTopNavNoise(text: string): string {
  return text
    .replace(
      /Sumário\s*\|\s*Orientações de Uso\s*\|\s*Links Importantes\s*\|\s*AEs do Ano\s*\|\s*Escopo\s*-?\s*Sequência\s*\|\s*(?:(?:Matriz|Farol(?:\s+da)?)\s+)?Prova Paulista/gi,
      ''
    )
    .replace(
      /Sumário\s*\|\s*Orientações de Uso\s*\|\s*Links Importantes[^\n]*/gi,
      ''
    )
    .replace(/Guia do Currículo Priorizado/gi, ' ')
    .trim();
}

function isTopNavToken(tok: PdfTextToken, pageHeight: number): boolean {
  // Top navigation strip in SEDUC-SP landscape slides sits in the top ~11% of the page (y > 480 on 540pt height)
  if (pageHeight > 0 && tok.y > pageHeight * 0.885) {
    if (
      /^(?:Sumário|Orientações de Uso|Links Importantes|AEs do Ano|Escopo\s*-?\s*Sequência|(?:Matriz|Farol(?:\s+da)?)\s+Prova Paulista|Guia do Currículo Priorizado|EF\s*\||EM\s*\||EFAF\s*\||EFAI\s*\||\|)$/i.test(
        tok.str.trim()
      )
    ) {
      return true;
    }
  }
  return false;
}

export function normalizeAnoSerie(raw: string): string | null {
  if (!raw) return null;
  const s = raw.trim();

  const anoMatch = s.match(/\b([1-9])\s*[º°o]?\s*Ano\b/i);
  if (anoMatch) {
    return `${anoMatch[1]}º Ano`;
  }

  const serieMatch = s.match(/\b([1-3])\s*[ªº°a]?\s*S[ée]rie(?:\s*(?:do\s*)?(?:EM|Ensino\s*M[ée]dio))?\b/i);
  if (serieMatch) {
    return `${serieMatch[1]}ª Série EM`;
  }

  const emShort = s.match(/\b([1-3])\s*[ªº°]?\s*EM\b/i);
  if (emShort) {
    return `${emShort[1]}ª Série EM`;
  }

  return null;
}

export function normalizeBimester(raw: string): BimesterCode | null {
  if (!raw) return null;
  const s = raw.trim().toUpperCase();
  if (s === '1B' || s === '2B' || s === '3B' || s === '4B') return s as BimesterCode;
  const m = raw.match(/\b([1-4])\s*[º°o]?\s*bim(?:estre|\.)?/i);
  if (m) return `${m[1]}B` as BimesterCode;
  return null;
}

function detectAllBimestersInText(text: string): BimesterCode[] {
  const found = new Set<BimesterCode>();
  const regex = /\b([1-4])\s*[º°o]?\s*bim(?:estre|\.)?|\bbimestre\s*([1-4])\b/gi;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const digit = m[1] || m[2];
    if (digit) found.add(`${digit}B` as BimesterCode);
  }
  return Array.from(found).sort((a, b) => BIM_ORDER[a] - BIM_ORDER[b]);
}

function detectGradeFromSkillCode(text: string): string | null {
  const prioMatch = text.match(/Habilidade\s+priorizada\s*:?\s*(EF0?([1-9])[A-Z]{2}\d+[A-Z]?)/i);
  if (prioMatch) {
    return `${Number(prioMatch[2])}º Ano`;
  }
  const efMatch = text.match(/\bEF0?([1-9])[A-Z]{2}\d+/i);
  if (efMatch) {
    return `${Number(efMatch[1])}º Ano`;
  }
  return null;
}

function detectComponenteFromText(sampleText: string, fileName: string): { componente: string; etapa: string } {
  const headerMatch = sampleText.match(/\b(EF(?:AF|AI)?|EM)\s*\|\s*([^\n|]{3,40})/i);
  let etapa = '';
  let componente = '';

  if (headerMatch) {
    etapa = headerMatch[1].toUpperCase();
    const candidate = headerMatch[2].trim().replace(/\s+/g, ' ');
    for (const disc of KNOWN_DISCIPLINES) {
      if (candidate.toLowerCase().includes(disc.toLowerCase())) {
        componente = disc;
        break;
      }
    }
    if (!componente && candidate.length <= 35 && !/sumário|orientações/i.test(candidate)) {
      componente = candidate;
    }
  }

  if (!componente) {
    for (const disc of KNOWN_DISCIPLINES) {
      const rx = new RegExp(`\\b${disc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (rx.test(sampleText)) {
        componente = disc;
        break;
      }
    }
  }

  if (!componente && fileName) {
    const upper = fileName.toUpperCase();
    const abbrevMap: Array<[RegExp, string]> = [
      [/\bHIST\b|HISTORIA|HISTÓRIA/, 'História'],
      [/\bMAT\b|MATEMATICA|MATEMÁTICA/, 'Matemática'],
      [/\bLP\b|\bPORT\b|PORTUGUESA/, 'Língua Portuguesa'],
      [/\bGEO\b|GEOGRAFIA/, 'Geografia'],
      [/\bCIEN\b|CIENCIAS|CIÊNCIAS/, 'Ciências'],
      [/\bING\b|INGLES|INGLÊS/, 'Inglês'],
      [/\bARTE\b/, 'Arte'],
      [/\bEDFIS\b|\bEFIS\b|EDUCA[CÇ][AÃ]O\s*F[IÍ]SICA/, 'Educação Física'],
      [/\bBIO\b|BIOLOGIA/, 'Biologia'],
      [/\bFIS\b|FISICA|FÍSICA/, 'Física'],
      [/\bQUIM\b|QUIMICA|QUÍMICA/, 'Química'],
      [/\bFILO\b|FILOSOFIA/, 'Filosofia'],
      [/\bSOCIO\b|SOCIOLOGIA/, 'Sociologia'],
    ];
    for (const [rx, name] of abbrevMap) {
      if (rx.test(upper)) {
        componente = name;
        break;
      }
    }
  }

  if (!etapa) {
    if (/\bEFAF\b|Anos Finais/i.test(sampleText)) etapa = 'EFAF';
    else if (/\bEFAI\b|Anos Iniciais/i.test(sampleText)) etapa = 'EFAI';
    else if (/\bEnsino Médio\b|\bEM\b/i.test(sampleText)) etapa = 'EM';
  }

  return { componente, etapa };
}

function detectYearFromText(sampleText: string, fileName: string): number | null {
  const fromFile = fileName.match(/\b(202[4-9]|203[0-5])\b/);
  if (fromFile) return Number(fromFile[1]);

  const matches = sampleText.match(/\b(202[4-9]|203[0-5])\b/g);
  if (matches && matches.length > 0) {
    const years = matches.map(Number).filter(y => y >= 2024 && y <= 2035);
    if (years.length > 0) {
      return Math.max(...years);
    }
  }
  return null;
}

function extractTokensFromItems(items: any[]): PdfTextToken[] {
  if (!Array.isArray(items) || items.length === 0) return [];
  const tokens: PdfTextToken[] = [];
  for (const item of items) {
    if (!item || typeof item.str !== 'string') continue;
    const str = item.str;
    if (!str.trim()) continue;
    const tr = item.transform || [1, 0, 0, 1, 0, 0];
    tokens.push({
      str,
      x: Number(tr[4]) || 0,
      y: Number(tr[5]) || 0,
      width: Number(item.width) || 0,
    });
  }
  return tokens;
}

/**
 * Joins a list of tokens into readable lines sorted top-to-bottom, left-to-right.
 */
function joinTokensToLines(tokens: PdfTextToken[], columnGap = 16): string[] {
  if (tokens.length === 0) return [];
  const sorted = [...tokens].sort((a, b) => {
    if (Math.abs(b.y - a.y) > 3.2) return b.y - a.y;
    return a.x - b.x;
  });

  const lines: PdfTextToken[][] = [];
  for (const tok of sorted) {
    const lastLine = lines[lines.length - 1];
    if (!lastLine || Math.abs(lastLine[0].y - tok.y) > 3.2) {
      lines.push([tok]);
    } else {
      lastLine.push(tok);
    }
  }

  const outputLines: string[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.x - b.x);
    let built = '';
    let prevEndX = -Infinity;
    for (const tok of line) {
      const piece = tok.str;
      if (built) {
        const gap = tok.x - prevEndX;
        if (columnGap > 0 && gap > columnGap) {
          built += ' | ';
        } else if (gap > 1.2 && !built.endsWith(' ') && !piece.startsWith(' ') && !/^[,.;:!?)\]]/.test(piece)) {
          built += ' ';
        }
      }
      built += piece;
      prevEndX = tok.x + Math.max(tok.width, piece.length * 3.2);
    }
    const clean = built.replace(/\s{2,}/g, ' ').trim();
    if (clean) outputLines.push(clean);
  }
  return outputLines;
}

function joinCellTokens(tokens: PdfTextToken[]): string {
  const lines = joinTokensToLines(tokens, 0);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function joinFlowTokens(tokens: PdfTextToken[]): string {
  const lines = joinTokensToLines(tokens, 0);
  if (lines.length === 0) return '';
  let out = '';
  for (const line of lines) {
    if (!out) {
      out = line;
    } else if (/^[-•●▪]\s*/.test(line)) {
      out += '\n' + line;
    } else if (out.endsWith('-')) {
      out += line;
    } else {
      out += ' ' + line;
    }
  }
  return out.replace(/\s{2,}/g, ' ').trim();
}

async function yieldRuntimeTick(): Promise<void> {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    await new Promise<void>(resolve => {
      window.requestAnimationFrame(() => {
        window.setTimeout(resolve, 0);
      });
    });
    return;
  }
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}

/**
 * Extrai texto página a página de um PDF de Material Digital (SEDUC-SP) a partir
 * de um documento PDF.js já aberto, preservando ordem visual de leitura e separando
 * colunas quando a página contém o layout lado a lado de "Conteúdos" e "Objetivos".
 */
export async function extractPdfSlidesFromPdfDoc(
  pdfDoc: any,
  onSlideProgress?: (current: number, total: number) => void
): Promise<Array<{ pageNumber: number; text: string }>> {
  const totalPages = Number(pdfDoc?.numPages) || 0;
  const slides: Array<{ pageNumber: number; text: string }> = [];

  try {
    for (let p = 1; p <= totalPages; p++) {
      const page = await pdfDoc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const pageW = vp.width || 960;
      const content = await page.getTextContent();
      const tokens = extractTokensFromItems(content.items || []);

      // Se a página tem "Conteúdos" na metade esquerda e "Objetivos" na metade direita,
      // ou se é o slide 2 com listas com marcadores nas duas metades (cabeçalhos vetorizados no PDF SEDUC-SP),
      // extrai primeiro a coluna esquerda e depois a coluna direita para não misturar linhas.
      const hasLeftCont = tokens.some(
        t => t.x < pageW * 0.45 && /^conte[uú]dos?$/i.test(t.str.trim())
      );
      const hasRightObj = tokens.some(
        t => t.x >= pageW * 0.42 && /^objetivos?$/i.test(t.str.trim())
      );
      const leftBullets = p === 2 ? tokens.filter(t => t.x < pageW * 0.46 && /[●•▪]/.test(t.str)).length : 0;
      const rightBullets = p === 2 ? tokens.filter(t => t.x >= pageW * 0.46 && /[●•▪]/.test(t.str)).length : 0;

      let text: string;
      if ((hasLeftCont && hasRightObj) || (p === 2 && leftBullets > 0 && rightBullets > 0)) {
        const splitX = pageW * 0.46;
        const leftLines = joinTokensToLines(
          tokens.filter(t => t.x < splitX),
          0
        );
        const rightLines = joinTokensToLines(
          tokens.filter(t => t.x >= splitX),
          0
        );
        const leftPart = hasLeftCont ? leftLines : ['Conteúdos', ...leftLines];
        const rightPart = hasRightObj ? rightLines : ['Objetivos', ...rightLines];
        text = [...leftPart, '', ...rightPart].join('\n');
      } else {
        text = joinTokensToLines(tokens, 0).join('\n');
      }

      slides.push({ pageNumber: p, text });
      if (typeof page.cleanup === 'function') {
        page.cleanup();
      }

      if (p === 1 || p === totalPages || p % 2 === 0) {
        onSlideProgress?.(p, totalPages);
        await yieldRuntimeTick();
      }
    }
  } finally {
    if (typeof pdfDoc?.destroy === 'function') {
      await pdfDoc.destroy();
    }
  }

  return slides;
}

export interface PdfIndexProgressEvent {
  page: number;
  totalPages: number;
  percent: number;
  phase: 'reading_pages' | 'classifying';
}

export async function indexPrioritizedCurriculumFromPdfDoc(
  pdfDoc: any,
  fileName: string,
  onProgress?: (event: PdfIndexProgressEvent) => void
): Promise<IndexedCurriculumPdf> {
  const startedAt = Date.now();
  const totalPages = Number(pdfDoc?.numPages) || 0;

  onProgress?.({
    page: 0,
    totalPages,
    percent: 1,
    phase: 'reading_pages',
  });

  const rawPages: Array<{
    pageNumber: number;
    pageWidth: number;
    pageHeight: number;
    text: string;
    tokens: PdfTextToken[];
  }> = [];
  let totalChars = 0;

  try {
    for (let p = 1; p <= totalPages; p++) {
      const page = await pdfDoc.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const tokens = extractTokensFromItems(content.items || []);
      const text = joinTokensToLines(tokens, 16).join('\n');
      totalChars += text.length;
      rawPages.push({
        pageNumber: p,
        pageWidth: vp.width || 960,
        pageHeight: vp.height || 540,
        text,
        tokens,
      });
      if (typeof page.cleanup === 'function') {
        page.cleanup();
      }

      // Emite progresso real e cede controle à thread principal em pequenos lotes (a cada 2 páginas)
      if (p === 1 || p === totalPages || p % 2 === 0) {
        const percent = Math.min(92, Math.max(2, Math.round((p / Math.max(1, totalPages)) * 90)));
        onProgress?.({
          page: p,
          totalPages,
          percent,
          phase: 'reading_pages',
        });
        await yieldRuntimeTick();
      }
    }
  } finally {
    if (typeof pdfDoc?.destroy === 'function') {
      await pdfDoc.destroy();
    }
  }

  onProgress?.({
    page: totalPages,
    totalPages,
    percent: 95,
    phase: 'classifying',
  });
  await yieldRuntimeTick();

  const metaSample = rawPages
    .slice(0, Math.min(8, rawPages.length))
    .map(p => p.text)
    .join('\n');
  const { componente, etapa } = detectComponenteFromText(metaSample, fileName);
  const anoLetivo = detectYearFromText(metaSample, fileName);

  const pages: IndexedPdfPage[] = [];
  let currentAeGrade: string | null = null;
  let currentEscopoGrade: string | null = null;
  let currentEscopoBim: BimesterCode | null = null;
  let currentPpGrade: string | null = null;
  let currentPpBim: BimesterCode | null = null;
  let currentEvalGrade: string | null = null;
  let activeMacroSection: 'none' | 'ae' | 'escopo' | 'prova_paulista' | 'saresp_saeb' = 'none';

  for (const rp of rawPages) {
    const body = stripTopNavNoise(rp.text);
    const headerSlice = body.slice(0, 500);
    const explicitGrade = normalizeAnoSerie(headerSlice) || normalizeAnoSerie(body.slice(0, 950));
    const explicitBimsHeader = detectAllBimestersInText(headerSlice);

    // Detect section divider / cover slides
    const isShortDivider = body.length < 180;
    if (isShortDivider) {
      if (/Prova\s+Paulista|Farol/i.test(body)) {
        activeMacroSection = 'prova_paulista';
      } else if (/SARESP|SAEB/i.test(body)) {
        activeMacroSection = 'saresp_saeb';
      } else if (/Escopo\s*-?\s*Sequ[êe]ncia/i.test(body)) {
        activeMacroSection = 'escopo';
      } else if (/Aprendizagens\s+Essenciais/i.test(body)) {
        activeMacroSection = 'ae';
      }
    } else if (/(?:Matriz|Farol(?:\s+da)?)\s+Prova\s+Paulista/i.test(headerSlice)) {
      activeMacroSection = 'prova_paulista';
    } else if (/(?:Aprendizagens\s+focadas|Foco\s+(?:no\s+|em\s+)?(?:SARESP|SAEB)|Matriz\s+(?:do\s+)?(?:SARESP|SAEB)|SARESP\s+e\s+SAEB|SAEB\s+e\s+SARESP)/i.test(headerSlice)) {
      activeMacroSection = 'saresp_saeb';
    }

    let section: PdfPageSection = 'other';
    let anoSerie: string | null = explicitGrade;
    let bimestres: BimesterCode[] = [];
    let aeCode: string | null = null;

    const hasEscopoSignal =
      !isShortDivider &&
      (/Escopo\s*-\s*Sequ[êe]ncia/i.test(body) ||
        (/Objetivos de aprendizagem/i.test(body) && /Aprendizagem Essencial/i.test(body) && /\bAula\b/i.test(body)));

    const hasAeDetailSignal =
      !isShortDivider &&
      !hasEscopoSignal &&
      (/Habilidade priorizada/i.test(body) ||
        /De Olho na Prova Paulista/i.test(body) ||
        /De Olho no SARESP/i.test(body) ||
        /De Olho no SAEB/i.test(body)) &&
      (/Conhecimentos Pr[ée]vios/i.test(body) ||
        /Habilidades Relacionadas/i.test(body) ||
        /Materiais Digitais/i.test(body) ||
        /Livro do Estudante/i.test(body));

    const hasAeOverviewSignal =
      !isShortDivider &&
      !hasEscopoSignal &&
      !hasAeDetailSignal &&
      /Aprendizagens Essenciais do Ano/i.test(body);

    const hasSarespSaebFocusSignal =
      !isShortDivider &&
      !hasEscopoSignal &&
      !hasAeDetailSignal &&
      !hasAeOverviewSignal &&
      !/(?:Matriz|Farol(?:\s+da)?)\s+Prova\s+Paulista/i.test(headerSlice) &&
      (
        /(?:Aprendizagens\s+focadas|Foco\s+(?:no\s+|em\s+)?(?:SARESP|SAEB)|Matriz\s+(?:do\s+)?(?:SARESP|SAEB)|SARESP\s+e\s+SAEB|SAEB\s+e\s+SARESP|De\s+Olho\s+no\s+(?:SARESP|SAEB))/i.test(body) ||
        (activeMacroSection === 'saresp_saeb' &&
          body.length > 90 &&
          (/\b(?:SARESP|SAEB)\b/i.test(body) ||
            /\bAE\s*\d+\b/i.test(body) ||
            /\b(?:EF\d{2}[A-Z]{2}\d+|EM13[A-Z]{2,4}\d+)\b/.test(body)))
      );

    // Aceita "Matriz Prova Paulista" (2026), "Farol Prova Paulista" / "Farol da Prova Paulista" (2027)
    // ou qualquer tabela/seção referente à Prova Paulista.
    const hasProvaPaulistaSignal =
      !isShortDivider &&
      !hasEscopoSignal &&
      !hasAeDetailSignal &&
      !hasAeOverviewSignal &&
      !hasSarespSaebFocusSignal &&
      ((/Grupo\s*1/i.test(body) && /Grupo\s*2/i.test(body) && (/Grupo\s*3/i.test(body) || /\bAulas?\b/i.test(body))) ||
        (/(?:Matriz|Farol(?:\s+da)?)\s+Prova\s+Paulista/i.test(body) &&
          (Boolean(explicitGrade) ||
            explicitBimsHeader.length > 0 ||
            /\bAulas?\b/i.test(body) ||
            /Habilidade/i.test(body) ||
            /\bAE\s*\d+\b/i.test(body) ||
            /\b(?:EF\d{2}[A-Z]{2}\d+|EM13[A-Z]{2,4}\d+)\b/.test(body))) ||
        (/Prova\s+Paulista/i.test(body) &&
          (/\bAulas?\b/i.test(body) ||
            /Habilidade/i.test(body) ||
            /Unidade\s+Tem[áa]tica/i.test(body) ||
            /Grupo\s*1/i.test(body) ||
            /Farol/i.test(body) ||
            /Descritor/i.test(body) ||
            /N[ií]vel/i.test(body) ||
            /\bAE\s*\d+\b/i.test(body))) ||
        (/Farol/i.test(body) &&
          (/\bAulas?\b/i.test(body) || /Habilidade/i.test(body) || /\bAE\s*\d+\b/i.test(body) || /\b(?:EF\d{2}[A-Z]{2}\d+|EM13[A-Z]{2,4}\d+)\b/.test(body))) ||
        (activeMacroSection === 'prova_paulista' &&
          body.length > 100 &&
          (Boolean(explicitGrade) ||
            explicitBimsHeader.length > 0 ||
            /\bAE\s*\d+\b/i.test(body) ||
            /\b(?:EF\d{2}[A-Z]{2}\d+|EM13[A-Z]{2,4}\d+)\b/.test(body))));

    if (rp.pageNumber <= 4 && !hasEscopoSignal && !hasProvaPaulistaSignal && !hasAeDetailSignal && !hasAeOverviewSignal && !hasSarespSaebFocusSignal) {
      section = 'cover_or_meta';
    } else if (hasEscopoSignal) {
      section = 'escopo';
      activeMacroSection = 'escopo';
      if (explicitGrade) currentEscopoGrade = explicitGrade;
      anoSerie = explicitGrade || currentEscopoGrade;

      if (explicitBimsHeader.length > 0) {
        currentEscopoBim = explicitBimsHeader[0];
        bimestres = [explicitBimsHeader[0]];
      } else {
        const allBims = detectAllBimestersInText(body);
        if (allBims.length > 0) {
          currentEscopoBim = allBims[0];
          bimestres = [allBims[0]];
        } else if (currentEscopoBim) {
          bimestres = [currentEscopoBim];
        }
      }
    } else if (hasSarespSaebFocusSignal) {
      section = 'saresp_saeb';
      activeMacroSection = 'saresp_saeb';
      const fromSkill = detectGradeFromSkillCode(body);
      anoSerie = explicitGrade || fromSkill || currentEvalGrade;
      if (anoSerie) currentEvalGrade = anoSerie;
      bimestres = detectAllBimestersInText(body);
    } else if (hasProvaPaulistaSignal) {
      section = 'prova_paulista';
      activeMacroSection = 'prova_paulista';
      if (explicitGrade) currentPpGrade = explicitGrade;
      const fromSkill = detectGradeFromSkillCode(body);
      anoSerie = explicitGrade || fromSkill || currentPpGrade;
      if (anoSerie) currentPpGrade = anoSerie;

      const allBims = detectAllBimestersInText(body);
      if (explicitBimsHeader.length === 1) {
        currentPpBim = explicitBimsHeader[0];
        bimestres = [explicitBimsHeader[0]];
      } else if (allBims.length > 0) {
        currentPpBim = allBims[0];
        bimestres = allBims;
      } else if (currentPpBim) {
        bimestres = [currentPpBim];
      }
    } else if (hasAeOverviewSignal) {
      section = 'ae_overview';
      activeMacroSection = 'ae';
      if (explicitGrade) {
        currentAeGrade = explicitGrade;
        anoSerie = explicitGrade;
      } else {
        currentAeGrade = null;
      }
      bimestres = detectAllBimestersInText(body);
    } else if (hasAeDetailSignal) {
      section = 'ae_detail';
      activeMacroSection = 'ae';
      const aeMatch = body.match(/\b(AE\s*\d+)\b/i);
      if (aeMatch) aeCode = aeMatch[1].replace(/\s+/g, '').toUpperCase();

      const fromSkill = detectGradeFromSkillCode(body);
      anoSerie = explicitGrade || fromSkill || currentAeGrade;
      if (anoSerie) currentAeGrade = anoSerie;

      bimestres = detectAllBimestersInText(body);
    }

    pages.push({
      pageNumber: rp.pageNumber,
      pageWidth: rp.pageWidth,
      pageHeight: rp.pageHeight,
      section,
      anoSerie,
      bimestres,
      aeCode,
      text: rp.text,
      tokens: rp.tokens,
    });
  }

  // Backfill `ae_overview` grade from immediately following `ae_detail` page
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].section === 'ae_overview' && !pages[i].anoSerie) {
      for (let j = i + 1; j < Math.min(i + 4, pages.length); j++) {
        if (pages[j].section === 'ae_detail' && pages[j].anoSerie) {
          pages[i].anoSerie = pages[j].anoSerie;
          break;
        }
      }
    }
  }

  // Assign grade to untagged EM AE sections by matching overview order to Escopo grade order
  const escopoGradesOrder: string[] = [];
  for (const p of pages) {
    if ((p.section === 'escopo' || p.section === 'prova_paulista') && p.anoSerie && !escopoGradesOrder.includes(p.anoSerie)) {
      escopoGradesOrder.push(p.anoSerie);
    }
  }
  const untaggedOverviews = pages.filter(p => p.section === 'ae_overview' && !p.anoSerie);
  if (untaggedOverviews.length > 0 && untaggedOverviews.length === escopoGradesOrder.length) {
    let overviewIdx = -1;
    for (const p of pages) {
      if (p.section === 'ae_overview') {
        overviewIdx++;
        if (!p.anoSerie && escopoGradesOrder[overviewIdx]) {
          p.anoSerie = escopoGradesOrder[overviewIdx];
        }
      } else if (p.section === 'ae_detail' && !p.anoSerie && overviewIdx >= 0 && escopoGradesOrder[overviewIdx]) {
        p.anoSerie = escopoGradesOrder[overviewIdx];
      }
    }
  }

  // Catalog all (anoSerie × bimestre) slices discovered in Escopo-Sequência and Prova Paulista
  const sliceMap = new Map<string, { anoSerie: string; bimestre: BimesterCode }>();
  for (const p of pages) {
    if ((p.section === 'escopo' || p.section === 'prova_paulista') && p.anoSerie && p.bimestres.length > 0) {
      for (const b of p.bimestres) {
        const key = `${p.anoSerie}__${b}`;
        if (!sliceMap.has(key)) {
          sliceMap.set(key, { anoSerie: p.anoSerie, bimestre: b });
        }
      }
    }
  }

  if (sliceMap.size === 0) {
    for (const p of pages) {
      if (p.section === 'ae_detail' && p.anoSerie && p.bimestres.length > 0) {
        for (const b of p.bimestres) {
          const key = `${p.anoSerie}__${b}`;
          if (!sliceMap.has(key)) {
            sliceMap.set(key, { anoSerie: p.anoSerie, bimestre: b });
          }
        }
      }
    }
  }

  const slices: CurriculumPdfSliceSummary[] = Array.from(sliceMap.entries())
    .map(([key, { anoSerie, bimestre }]) => {
      const selected = selectPagesForSlice(pages, anoSerie, bimestre);
      return {
        key,
        anoSerie,
        bimestre,
        pageCount: selected.all.length,
        aePages: selected.ae.length,
        escopoPages: selected.escopo.length,
        provaPaulistaPages: selected.provaPaulista.length,
        matrizPages: selected.provaPaulista.length,
        sarespSaebPages: selected.sarespSaeb.length,
        estimatedChars: selected.all.reduce((acc, pg) => acc + pg.text.length, 0),
      };
    })
    .sort((a, b) => {
      const sa = SERIES_SORT_ORDER[a.anoSerie] ?? 99;
      const sb = SERIES_SORT_ORDER[b.anoSerie] ?? 99;
      if (sa !== sb) return sa - sb;
      if (a.anoSerie !== b.anoSerie) return a.anoSerie.localeCompare(b.anoSerie, 'pt-BR');
      return BIM_ORDER[a.bimestre] - BIM_ORDER[b.bimestre];
    });

  return {
    fileName,
    totalPages,
    totalChars,
    isScanned: totalChars < Math.max(250, totalPages * 25),
    componenteCurricular: componente,
    anoLetivo,
    etapa,
    pages,
    slices,
    indexedAtMs: Date.now(),
    parseDurationMs: Date.now() - startedAt,
  };
}

function selectPagesForSlice(pages: IndexedPdfPage[], anoSerie: string, bimestre: BimesterCode) {
  const targetSerie = normalizeAnoSerie(anoSerie) || anoSerie.trim();

  const escopo = pages.filter(
    p => p.section === 'escopo' && p.anoSerie === targetSerie && p.bimestres.includes(bimestre)
  );
  const provaPaulista = pages.filter(
    p => p.section === 'prova_paulista' && p.anoSerie === targetSerie && p.bimestres.includes(bimestre)
  );

  // Collect AE codes referenced in Escopo-Sequência or Prova Paulista for this slice
  const referencedAeCodes = new Set<string>();
  for (const p of [...escopo, ...provaPaulista]) {
    const matches = p.text.match(/\bAE\s*\d+\b/gi) || [];
    for (const m of matches) {
      referencedAeCodes.add(m.replace(/\s+/g, '').toUpperCase());
    }
  }

  const ae = pages.filter(p => {
    if (p.section !== 'ae_detail') return false;
    if (p.anoSerie && p.anoSerie !== targetSerie) return false;
    if (p.aeCode && referencedAeCodes.size > 0 && referencedAeCodes.has(p.aeCode)) return true;
    if (p.bimestres.includes(bimestre)) return true;
    if (p.bimestres.length === 0 && referencedAeCodes.size === 0 && p.anoSerie === targetSerie) return true;
    return false;
  });

  // Páginas dedicadas a Aprendizagens focadas em SARESP / SAEB (2027+)
  const sarespSaeb = pages.filter(p => {
    if (p.section !== 'saresp_saeb') return false;
    if (p.anoSerie && p.anoSerie !== targetSerie) return false;
    if (p.bimestres.length > 0 && !p.bimestres.includes(bimestre)) return false;
    return true;
  });

  const seen = new Set<number>();
  const all: IndexedPdfPage[] = [];
  for (const pg of [...ae, ...escopo, ...provaPaulista, ...sarespSaeb]) {
    if (!seen.has(pg.pageNumber)) {
      seen.add(pg.pageNumber);
      all.push(pg);
    }
  }

  return { ae, escopo, provaPaulista, sarespSaeb, all };
}

export function buildSliceTextPayload(
  indexed: IndexedCurriculumPdf,
  anoSerie?: string,
  bimestre?: string
): {
  text: string;
  matchedPages: number;
  resolvedSerie: string;
  resolvedBimestre: BimesterCode;
} {
  const normSerie = anoSerie ? normalizeAnoSerie(anoSerie) || anoSerie.trim() : '';
  const normBim = bimestre ? normalizeBimester(bimestre) : null;

  const targetSlice =
    indexed.slices.find(s => (!normSerie || s.anoSerie === normSerie) && (!normBim || s.bimestre === normBim)) ||
    (normSerie ? indexed.slices.find(s => s.anoSerie === normSerie) : undefined) ||
    (normBim ? indexed.slices.find(s => s.bimestre === normBim) : undefined) ||
    indexed.slices[0];

  if (targetSlice) {
    const selected = selectPagesForSlice(indexed.pages, targetSlice.anoSerie, targetSlice.bimestre);
    const sections: string[] = [];

    sections.push(
      `=== METADADOS DO GUIA SEDUC-SP ===\nArquivo: ${indexed.fileName}\nComponente Curricular: ${indexed.componenteCurricular || 'identificar'}\nAno/Série Selecionado: ${targetSlice.anoSerie}\nBimestre Selecionado: ${targetSlice.bimestre}\nTotal de Páginas do PDF: ${indexed.totalPages} (recorte filtrado: ${selected.all.length} páginas)`
    );

    if (selected.ae.length > 0) {
      sections.push(
        `\n=== SEÇÃO 1: APRENDIZAGENS ESSENCIAIS, CONHECIMENTOS PRÉVIOS, SARESP E LIVRO DO ESTUDANTE ===\n` +
          selected.ae.map(p => `[Página ${p.pageNumber}]\n${stripTopNavNoise(p.text)}`).join('\n\n')
      );
    }

    if (selected.escopo.length > 0) {
      sections.push(
        `\n=== SEÇÃO 2: ESCOPO-SEQUÊNCIA DE AULAS (${targetSlice.anoSerie} - ${targetSlice.bimestre}) ===\n` +
          selected.escopo.map(p => `[Página ${p.pageNumber}]\n${stripTopNavNoise(p.text)}`).join('\n\n')
      );
    }

    if (selected.provaPaulista.length > 0) {
      sections.push(
        `\n=== SEÇÃO 3: PROVA PAULISTA (MATRIZ / FAROL — ${targetSlice.anoSerie} - ${targetSlice.bimestre}) ===\n` +
          selected.provaPaulista.map(p => `[Página ${p.pageNumber}]\n${stripTopNavNoise(p.text)}`).join('\n\n')
      );
    }

    return {
      text: sections.join('\n\n').slice(0, 120000),
      matchedPages: selected.all.length,
      resolvedSerie: targetSlice.anoSerie,
      resolvedBimestre: targetSlice.bimestre,
    };
  }

  const allText = indexed.pages
    .map(p => `[Página ${p.pageNumber}]\n${stripTopNavNoise(p.text)}`)
    .join('\n\n')
    .slice(0, 120000);

  return {
    text: allText,
    matchedPages: indexed.totalPages,
    resolvedSerie: normSerie || '',
    resolvedBimestre: normBim || '1B',
  };
}

// ============================================================================
// EXTRATOR NATIVO DETERMINÍSTICO SEDUC-SP (100% LOCAL, ZERO IA, ZERO CRÉDITOS)
// ============================================================================

interface ParsedAeDetail {
  aeCode: string;
  aeDescription: string;
  prioritizedSkills: string[];
  relatedSkills: string[];
  previousSkills: string[];
  sarespDescriptor: string;
  saebDescriptor: string;
  provaPaulistaNote: string;
  livroByBimestre: Partial<Record<BimesterCode, string>>;
  lessonsByBimestre: Partial<Record<BimesterCode, number[]>>;
}

function parseLessonNumbersFromString(raw: string): number[] {
  const nums = new Set<number>();
  if (!raw) return [];
  // Handle ranges like "1 a 4" or "1-4"
  const rangeRx = /\b(\d{1,2})\s*(?:a|-|–|até)\s*(\d{1,2})\b/gi;
  let rm: RegExpExecArray | null;
  while ((rm = rangeRx.exec(raw)) !== null) {
    const start = Number(rm[1]);
    const end = Number(rm[2]);
    if (start >= 1 && end >= start && end <= 80) {
      for (let k = start; k <= end; k++) nums.add(k);
    }
  }
  const singleRx = /\b(\d{1,2})\b/g;
  let sm: RegExpExecArray | null;
  while ((sm = singleRx.exec(raw)) !== null) {
    const n = Number(sm[1]);
    if (n >= 1 && n <= 80) nums.add(n);
  }
  return Array.from(nums).sort((a, b) => a - b);
}

function isMeaningfulDescriptor(text: string): boolean {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  if (/^em\s+desenvolvimento\.?$/i.test(clean)) return false;
  if (/^n[ãa]o\s+(?:se\s+)?aplica\.?$/i.test(clean)) return false;
  if (/^n[ãa]o\s+h[áa]\.?$/i.test(clean)) return false;
  if (/^[-–—.,:;]+$/.test(clean)) return false;
  // Aceita códigos curtos de descritores (ex: D12, H05, M08, EF07MA04) ou textos >= 4 chars
  if (/\b(?:[DHM]\d{1,3}|EF\d{2}[A-Z]{2}\d+|EM13[A-Z]{2,4}\d+)\b/i.test(clean)) return true;
  return clean.length >= 4;
}

function parseAeDetailPage(page: IndexedPdfPage): ParsedAeDetail | null {
  const tokens = page.tokens.filter(t => !isTopNavToken(t, page.pageHeight));
  if (tokens.length === 0) return null;

  // Locate key section anchors by Y coordinate
  const habRelTok = tokens.find(t => /Habilidades\s+Relacionadas/i.test(t.str));
  const deOlhoPpTok = tokens.find(t => /(?:De\s+Olho\s+na|Farol(?:\s+da)?)\s+Prova\s+Paulista/i.test(t.str));
  const deOlhoSarespTok = tokens.find(t => /(?:De\s+Olho\s+no|Foco\s+(?:no\s+)?|Matriz\s+(?:do\s+)?)SARESP/i.test(t.str));
  const deOlhoSaebTok = tokens.find(t => /(?:De\s+Olho\s+no|Foco\s+(?:no\s+)?|Matriz\s+(?:do\s+)?)SAEB/i.test(t.str));
  const conPrevTok = tokens.find(t => /Conhecimentos\s+Pr[ée]vios/i.test(t.str));
  const paraDesenvTok = tokens.find(t => /Para\s+desenvolver\s+a\s+aprendizagem/i.test(t.str));
  const habPrioTok = tokens.find(t => /Habilidade\s+priorizada/i.test(t.str));

  const middleTopY = habRelTok?.y ?? deOlhoPpTok?.y ?? deOlhoSarespTok?.y ?? deOlhoSaebTok?.y ?? 395;
  const bottomTopY = paraDesenvTok?.y ?? 260;

  // 1. Top area: AE title/description (left) and Habilidade priorizada (right)
  const prioSplitX = habPrioTok ? habPrioTok.x - 15 : page.pageWidth * 0.62;
  const topLeftTokens = tokens.filter(t => t.y > middleTopY + 12 && t.x < prioSplitX);
  const topRightTokens = tokens.filter(t => t.y > middleTopY + 12 && t.x >= prioSplitX);

  const topLeftText = joinFlowTokens(topLeftTokens);
  const aeMatch = topLeftText.match(/\b(AE\s*\d+)\s*[-–:]?\s*([\s\S]+)/i);
  const aeCode = (aeMatch ? aeMatch[1].replace(/\s+/g, '').toUpperCase() : page.aeCode || '').trim();
  const aeDescription = aeMatch
    ? aeMatch[2]
        .replace(/\b6º\s*7º\s*8º\s*9º\b.*$/i, '')
        .replace(/\b1ª\s*2ª\s*3ª\b.*$/i, '')
        .trim()
    : '';

  const topRightText = joinFlowTokens(topRightTokens);
  const prioritizedSkills = Array.from(new Set(topRightText.match(SKILL_CODE_RX) || []));

  // 2. Middle band: Habilidades Relacionadas, Conhecimentos Prévios, Prova Paulista, SARESP, SAEB
  const col1MaxX = deOlhoPpTok ? deOlhoPpTok.x - 15 : 220;
  const ppMinX = deOlhoPpTok ? deOlhoPpTok.x - 15 : 220;
  const ppMaxX = deOlhoSarespTok ? deOlhoSarespTok.x - 15 : 415;
  const sarespMinX = deOlhoSarespTok ? deOlhoSarespTok.x - 15 : 415;
  const sarespMaxX = deOlhoSaebTok ? deOlhoSaebTok.x - 15 : 610;
  const saebMinX = deOlhoSaebTok ? deOlhoSaebTok.x - 15 : 610;
  const saebMaxX = page.pageWidth * 0.84;

  const midTokens = tokens.filter(t => t.y < middleTopY - 4 && t.y > bottomTopY + 6);

  const conPrevY = conPrevTok ? conPrevTok.y : bottomTopY + 6;
  const relatedTokens = midTokens.filter(t => t.x < col1MaxX && t.y > conPrevY + 4);
  const prevTokens = midTokens.filter(t => t.x < col1MaxX && t.y < conPrevY - 4);

  const relatedSkills = Array.from(new Set(joinFlowTokens(relatedTokens).match(SKILL_CODE_RX) || []));
  const previousSkills = Array.from(new Set(joinFlowTokens(prevTokens).match(SKILL_CODE_RX) || []));

  const ppNoteRaw = joinFlowTokens(midTokens.filter(t => t.x >= ppMinX && t.x < ppMaxX));
  const sarespRaw = joinFlowTokens(midTokens.filter(t => t.x >= sarespMinX && t.x < sarespMaxX));
  const saebRaw = joinFlowTokens(midTokens.filter(t => t.x >= saebMinX && t.x < saebMaxX));

  const provaPaulistaNote = isMeaningfulDescriptor(ppNoteRaw) ? ppNoteRaw : '';
  const sarespDescriptor = isMeaningfulDescriptor(sarespRaw) ? sarespRaw : '';
  const saebDescriptor = isMeaningfulDescriptor(saebRaw) ? saebRaw : '';

  // 3. Bottom band: Materiais Digitais (bimestres + aulas) & Livro do Estudante
  const matTok = tokens.find(t => t.y <= bottomTopY && /Materiais/i.test(t.str));
  const livroTok = tokens.find(t => t.y <= bottomTopY && /Livro\s+do\s+Estudante/i.test(t.str));
  const matMinX = matTok ? matTok.x - 20 : 515;
  const livroMinX = livroTok ? livroTok.x - 15 : 615;
  const tableHeaderY = Math.min(matTok?.y ?? bottomTopY - 18, livroTok?.y ?? bottomTopY - 18);

  const matTokens = tokens.filter(t => t.y < tableHeaderY - 4 && t.x >= matMinX && t.x < livroMinX);
  const livroTokens = tokens.filter(t => t.y < tableHeaderY - 4 && t.x >= livroMinX && t.x < page.pageWidth * 0.85);

  const livroByBimestre: Partial<Record<BimesterCode, string>> = {};
  const lessonsByBimestre: Partial<Record<BimesterCode, number[]>> = {};

  // Find bimester anchor Y coordinates in Materiais Digitais column
  const matLines = joinTokensToLines(matTokens, 0);
  const bimAnchors: Array<{ bim: BimesterCode; y: number }> = [];
  for (const tok of matTokens) {
    const b = normalizeBimester(tok.str);
    if (b && !bimAnchors.some(a => a.bim === b)) {
      bimAnchors.push({ bim: b, y: tok.y });
    }
  }
  bimAnchors.sort((a, b) => b.y - a.y);

  if (bimAnchors.length > 0) {
    for (let i = 0; i < bimAnchors.length; i++) {
      const cur = bimAnchors[i];
      const upperY = i === 0 ? tableHeaderY : (bimAnchors[i - 1].y + cur.y) / 2;
      const lowerY = i === bimAnchors.length - 1 ? 0 : (cur.y + bimAnchors[i + 1].y) / 2;

      const matBandText = joinFlowTokens(matTokens.filter(t => t.y <= upperY && t.y >= lowerY));
      const withoutBimLabel = matBandText.replace(/\b[1-4]\s*[º°o]?\s*bim\.?\s*:?/gi, '');
      const lessonNums = parseLessonNumbersFromString(withoutBimLabel);
      if (lessonNums.length > 0) lessonsByBimestre[cur.bim] = lessonNums;

      const livroBandText = joinFlowTokens(livroTokens.filter(t => t.y <= upperY + 8 && t.y >= lowerY - 8));
      if (livroBandText) livroByBimestre[cur.bim] = livroBandText;
    }
  } else {
    const joinedMat = matLines.join(' ');
    const bims = detectAllBimestersInText(joinedMat);
    const allLivro = joinFlowTokens(livroTokens);
    for (const b of bims) {
      if (allLivro) livroByBimestre[b] = allLivro;
    }
  }

  if (!aeCode && !aeDescription) return null;

  return {
    aeCode: aeCode || 'AE',
    aeDescription,
    prioritizedSkills,
    relatedSkills,
    previousSkills,
    sarespDescriptor,
    saebDescriptor,
    provaPaulistaNote,
    livroByBimestre,
    lessonsByBimestre,
  };
}

interface ParsedExternalFocusBlock {
  aeCode: string;
  skillCodes: string[];
  lessonNumbers: number[];
  isSaresp: boolean;
  descritorSaresp: string;
  isSaeb: boolean;
  descritorSaeb: string;
}

/**
 * Interpreta páginas dedicadas a "Aprendizagens focadas em SAEB e SARESP" (ou Foco/Matriz SARESP/SAEB).
 */
function parseSarespSaebFocusPage(page: IndexedPdfPage, saebApplicable: boolean): ParsedExternalFocusBlock[] {
  const tokens = page.tokens.filter(t => !isTopNavToken(t, page.pageHeight));
  if (tokens.length === 0) return [];

  const bodyFull = stripTopNavNoise(page.text);
  const pageMentionsSaresp = /\bSARESP\b/i.test(bodyFull);
  const pageMentionsSaeb = saebApplicable && /\bSAEB\b/i.test(bodyFull);

  // Detect optional side-by-side SARESP & SAEB column headers
  const sarespColHdr = tokens.find(t => /SARESP/i.test(t.str) && t.y > page.pageHeight * 0.65);
  const saebColHdr = tokens.find(t => /SAEB/i.test(t.str) && t.y > page.pageHeight * 0.65);
  const splitTwoCols =
    Boolean(sarespColHdr && saebColHdr && Math.abs((sarespColHdr?.x || 0) - (saebColHdr?.x || 0)) > 110);

  const headerY = Math.min(sarespColHdr?.y ?? page.pageHeight * 0.85, saebColHdr?.y ?? page.pageHeight * 0.85);
  const bodyTokens = tokens.filter(t => t.y < headerY - 8 && t.y > 12);

  // Anchor rows by AE code or skill code
  const aeAnchors = bodyTokens
    .filter(t => /\bAE\s*\d+\b/i.test(t.str))
    .map(t => ({
      aeCode: (t.str.match(/\b(AE\s*\d+)\b/i)?.[1] || '').replace(/\s+/g, '').toUpperCase(),
      y: t.y,
    }))
    .sort((a, b) => b.y - a.y);

  const rowAnchors: Array<{ aeCode: string; y: number }> = [];
  for (const a of aeAnchors) {
    if (!rowAnchors.some(prev => Math.abs(prev.y - a.y) < 28)) {
      rowAnchors.push(a);
    }
  }

  if (rowAnchors.length === 0) {
    const skillAnchors = bodyTokens
      .filter(t => /\b(?:EF\d{2}[A-Z]{2}\d+|EM13[A-Z]{2,4}\d+)\b/.test(t.str))
      .sort((a, b) => b.y - a.y);
    for (const st of skillAnchors) {
      if (!rowAnchors.some(prev => Math.abs(prev.y - st.y) < 24)) {
        rowAnchors.push({ aeCode: '', y: st.y });
      }
    }
  }

  const effectiveAnchors = rowAnchors.length > 0 ? rowAnchors : [{ aeCode: '', y: (headerY - 12) / 2 }];
  const blocks: ParsedExternalFocusBlock[] = [];

  for (let i = 0; i < effectiveAnchors.length; i++) {
    const cur = effectiveAnchors[i];
    const upperY = i === 0 ? headerY - 6 : (effectiveAnchors[i - 1].y + cur.y) / 2;
    const lowerY = i === effectiveAnchors.length - 1 ? 10 : (cur.y + effectiveAnchors[i + 1].y) / 2;
    const band = bodyTokens.filter(t => t.y <= upperY && t.y > lowerY);
    if (band.length === 0) continue;

    const bandText = joinFlowTokens(band);
    const skillCodes = Array.from(new Set(bandText.match(SKILL_CODE_RX) || []));
    const inlineAulas = bandText.match(/Aulas?\s*:?\s*([\d,\s.\-–a]+)/i);
    const lessonNumbers = inlineAulas ? parseLessonNumbersFromString(inlineAulas[1]) : [];

    let descritorSaresp = '';
    let descritorSaeb = '';
    let isSaresp = false;
    let isSaeb = false;

    if (splitTwoCols && sarespColHdr && saebColHdr) {
      const sarespLeft = sarespColHdr.x < saebColHdr.x;
      const midX = (sarespColHdr.x + saebColHdr.x) / 2;
      const sarespTokens = band.filter(t => (sarespLeft ? t.x >= sarespColHdr.x - 25 && t.x < midX : t.x >= midX));
      const saebTokens = band.filter(t => (sarespLeft ? t.x >= midX : t.x >= saebColHdr.x - 25 && t.x < midX));
      const rawSaresp = joinFlowTokens(sarespTokens);
      const rawSaeb = joinFlowTokens(saebTokens);
      if (isMeaningfulDescriptor(rawSaresp)) {
        isSaresp = true;
        descritorSaresp = rawSaresp.slice(0, 450);
      }
      if (saebApplicable && isMeaningfulDescriptor(rawSaeb)) {
        isSaeb = true;
        descritorSaeb = rawSaeb.slice(0, 450);
      }
    } else {
      const rowHasSaresp = /\bSARESP\b/i.test(bandText) || (pageMentionsSaresp && !/\bSAEB\b/i.test(bandText));
      const rowHasSaeb = saebApplicable && (/\bSAEB\b/i.test(bandText) || (pageMentionsSaeb && !/\bSARESP\b/i.test(bandText)));
      const bothOnPage = pageMentionsSaresp && pageMentionsSaeb && !/\bSARESP\b/i.test(bandText) && !/\bSAEB\b/i.test(bandText);

      const cleanedDesc = bandText
        .replace(/\bAE\s*\d+\b\s*[-–:]?/gi, '')
        .replace(/\s{2,}/g, ' ')
        .trim()
        .slice(0, 450);

      if (rowHasSaresp || bothOnPage) {
        isSaresp = true;
        descritorSaresp = isMeaningfulDescriptor(cleanedDesc) ? cleanedDesc : 'Foco prioritário SARESP';
      }
      if (saebApplicable && (rowHasSaeb || bothOnPage)) {
        isSaeb = true;
        descritorSaeb = isMeaningfulDescriptor(cleanedDesc) ? cleanedDesc : 'Foco prioritário SAEB';
      }
    }

    if (isSaresp || isSaeb) {
      blocks.push({
        aeCode: cur.aeCode || (bandText.match(/\b(AE\s*\d+)\b/i)?.[1] || '').replace(/\s+/g, '').toUpperCase(),
        skillCodes,
        lessonNumbers,
        isSaresp,
        descritorSaresp,
        isSaeb,
        descritorSaeb,
      });
    }
  }

  return blocks;
}

interface ParsedEscopoRow {
  numero: string;
  titulo: string;
  conteudo: string;
  objetivos: string;
  habilidadePaulista: string;
  aeCode: string;
  aeFullText: string;
  inlineProvaPaulista: string;
}

function parseEscopoPage(page: IndexedPdfPage): ParsedEscopoRow[] {
  const tokens = page.tokens.filter(t => !isTopNavToken(t, page.pageHeight));
  if (tokens.length === 0) return [];

  // Locate column header tokens
  const aulaHdr = tokens.find(t => /^Aulas?$/i.test(t.str.trim()));
  const contHdr = tokens.find(t => /^Conte[úu]dos?$/i.test(t.str.trim()));
  const objHdr = tokens.find(t => /^Objetivos/i.test(t.str.trim()));
  const habHdr = tokens.find(t => /^Habilidades?$/i.test(t.str.trim()));
  const aeHdr = tokens.find(t => /^Aprendizagem/i.test(t.str.trim()));
  const ppHdr = tokens.find(t => /(?:Prova\s+Paulista|Farol)/i.test(t.str.trim()) && t.y > page.pageHeight * 0.72);

  const headerY = aulaHdr?.y ?? contHdr?.y ?? objHdr?.y ?? 439;

  // Compute adaptive X boundaries from headers (with SEDUC-SP standard fallbacks for 960pt width)
  const contMinX = contHdr ? Math.min(contHdr.x - 50, 172) : 172;
  const objMinX = objHdr ? Math.min(objHdr.x - 82, 330) : 330;
  const habMinX = habHdr ? habHdr.x - 10 : 642;
  const aeMinX = aeHdr ? Math.min(aeHdr.x - 50, 722) : 722;
  const ppMinX = ppHdr && ppHdr.x > aeMinX ? ppHdr.x - 15 : Infinity;

  // Body tokens strictly below header row
  const bodyTokens = tokens.filter(t => t.y < headerY - 8 && t.y > 12);
  if (bodyTokens.length === 0) return [];

  // Detect lesson number anchors in far-left subcolumn (x < 56)
  // Handles single numbers ("1", "10", "24") or "Aula 1"
  const numAnchors = bodyTokens
    .filter(t => t.x < Math.min(contMinX - 80, 60) && /^(?:Aula\s*)?(\d{1,2})$/i.test(t.str.trim()))
    .map(t => ({
      num: Number(t.str.trim().replace(/^Aula\s*/i, '')),
      y: t.y,
      x: t.x,
    }))
    .filter(a => a.num >= 1 && a.num <= 80)
    .sort((a, b) => b.y - a.y);

  // Deduplicate anchors that sit on the same Y (e.g. two digits "1" and "0" split into separate tokens!)
  const mergedAnchors: Array<{ numStr: string; y: number }> = [];
  for (const tok of bodyTokens
    .filter(t => t.x < Math.min(contMinX - 80, 56) && /^\d{1,2}$/.test(t.str.trim()))
    .sort((a, b) => (Math.abs(b.y - a.y) > 4 ? b.y - a.y : a.x - b.x))) {
    const last = mergedAnchors[mergedAnchors.length - 1];
    if (last && Math.abs(last.y - tok.y) <= 4) {
      last.numStr += tok.str.trim();
    } else {
      mergedAnchors.push({ numStr: tok.str.trim(), y: tok.y });
    }
  }

  const anchors =
    mergedAnchors.length >= numAnchors.length
      ? mergedAnchors.map(a => ({ num: Number(a.numStr), y: a.y })).filter(a => a.num >= 1 && a.num <= 80)
      : numAnchors;

  if (anchors.length === 0) return [];

  const rows: ParsedEscopoRow[] = [];
  for (let i = 0; i < anchors.length; i++) {
    const cur = anchors[i];
    const upperY = i === 0 ? headerY - 6 : (anchors[i - 1].y + cur.y) / 2;
    const lowerY = i === anchors.length - 1 ? 10 : (cur.y + anchors[i + 1].y) / 2;

    const band = bodyTokens.filter(t => t.y <= upperY && t.y > lowerY);

    const titleTokens = band.filter(t => t.x >= 50 && t.x < contMinX);
    const contTokens = band.filter(t => t.x >= contMinX && t.x < objMinX);
    const objTokens = band.filter(t => t.x >= objMinX && t.x < habMinX);
    const habTokens = band.filter(t => t.x >= habMinX && t.x < aeMinX);
    const aeTokens = band.filter(t => t.x >= aeMinX && t.x < ppMinX);
    const ppTokens = ppMinX < Infinity ? band.filter(t => t.x >= ppMinX) : [];

    const titulo = joinFlowTokens(titleTokens);
    const conteudo = joinCellTokens(contTokens);
    const objetivos = joinCellTokens(objTokens);
    const habRaw = joinFlowTokens(habTokens);
    const habCodes = Array.from(new Set(habRaw.match(SKILL_CODE_RX) || []));
    const habilidadePaulista = habCodes.length > 0 ? habCodes.join(', ') : habRaw.replace(/^-\s*/, '').trim();

    const aeFullText = joinFlowTokens(aeTokens);
    const aeCodeMatch = aeFullText.match(/\b(AE\s*\d+)\b/i);
    const aeCode = aeCodeMatch ? aeCodeMatch[1].replace(/\s+/g, '').toUpperCase() : '';
    const inlineProvaPaulista = joinFlowTokens(ppTokens);

    if (!titulo && !conteudo && !objetivos) continue;

    rows.push({
      numero: String(cur.num).padStart(2, '0'),
      titulo: titulo || `Aula ${String(cur.num).padStart(2, '0')}`,
      conteudo,
      objetivos,
      habilidadePaulista,
      aeCode,
      aeFullText,
      inlineProvaPaulista,
    });
  }

  return rows;
}

interface ParsedProvaPaulistaBlock {
  aeCode: string;
  skillCodes: string[];
  skillDescriptions: Array<{ codigo: string; descricao: string }>;
  lessonNumbers: number[];
  descriptorSummary: string;
}

function parseProvaPaulistaPage(page: IndexedPdfPage): ParsedProvaPaulistaBlock[] {
  const tokens = page.tokens.filter(t => !isTopNavToken(t, page.pageHeight));
  if (tokens.length === 0) return [];

  // Detect column headers (supports both 2026 "Matriz Prova Paulista" and 2027 "Farol Prova Paulista")
  const aulasHdr = tokens.find(t => /^Aulas?$/i.test(t.str.trim()));
  const g1Hdr = tokens.find(t => /^Grupo\s*1$/i.test(t.str.trim()));
  const g2Hdr = tokens.find(t => /^Grupo\s*2$/i.test(t.str.trim()));
  const g3Hdr = tokens.find(t => /^Grupo\s*3$/i.test(t.str.trim()));
  const unidadeHdr = tokens.find(t => /^Unidade/i.test(t.str.trim()));

  const headerY = Math.min(
    aulasHdr?.y ?? 435,
    g1Hdr?.y ?? 435,
    unidadeHdr?.y ?? 435
  );

  const bodyTokens = tokens.filter(t => t.y < headerY - 12 && t.y > 12);
  if (bodyTokens.length === 0) return [];

  // Find row anchors via "AE\d+" on the left half of the page, OR skill codes if no AE column
  const aeAnchors = bodyTokens
    .filter(t => t.x < page.pageWidth * 0.45 && /\bAE\s*\d+\b/i.test(t.str))
    .map(t => ({
      aeCode: (t.str.match(/\b(AE\s*\d+)\b/i)?.[1] || '').replace(/\s+/g, '').toUpperCase(),
      y: t.y,
    }))
    .sort((a, b) => b.y - a.y);

  // Deduplicate anchors that are very close vertically (same row)
  const rowAnchors: Array<{ aeCode: string; y: number }> = [];
  for (const a of aeAnchors) {
    if (!rowAnchors.some(prev => Math.abs(prev.y - a.y) < 35)) {
      rowAnchors.push(a);
    }
  }

  // Fallback: if 2027 Farol Prova Paulista doesn't repeat "AE1" in each row, split by skill code anchors on the left
  if (rowAnchors.length === 0) {
    const skillAnchors = bodyTokens
      .filter(t => t.x < page.pageWidth * 0.45 && /\b(?:EF\d{2}[A-Z]{2}\d+|EM13[A-Z]{2,4}\d+)\b/.test(t.str))
      .sort((a, b) => b.y - a.y);
    for (const st of skillAnchors) {
      if (!rowAnchors.some(prev => Math.abs(prev.y - st.y) < 30)) {
        rowAnchors.push({ aeCode: '', y: st.y });
      }
    }
  }

  // If still no row anchors, treat the entire page body as one Prova Paulista block
  const effectiveAnchors = rowAnchors.length > 0 ? rowAnchors : [{ aeCode: '', y: (headerY - 15) / 2 }];

  const blocks: ParsedProvaPaulistaBlock[] = [];

  // Column X boundaries when standard Matriz/Farol columns are present
  const hasGroupCols = Boolean(g1Hdr && g2Hdr);
  const g1MinX = g1Hdr ? g1Hdr.x - 65 : 445;
  const g2MinX = g2Hdr ? g2Hdr.x - 65 : 610;
  const g3MinX = g3Hdr ? g3Hdr.x - 50 : 775;
  const aulasMinX = aulasHdr ? aulasHdr.x - 22 : 378;
  const aulasMaxX = hasGroupCols ? g1MinX : aulasMinX + 75;
  const skillColMinX = 165;
  const skillColMaxX = unidadeHdr ? unidadeHdr.x - 15 : 315;

  for (let i = 0; i < effectiveAnchors.length; i++) {
    const cur = effectiveAnchors[i];
    // For multi-row Prova Paulista tables, note the AE label is often vertically centered in the row,
    // so midpoint between consecutive anchors splits rows cleanly!
    const upperY = i === 0 ? headerY - 10 : (effectiveAnchors[i - 1].y + cur.y) / 2;
    const lowerY = i === effectiveAnchors.length - 1 ? 10 : (cur.y + effectiveAnchors[i + 1].y) / 2;

    const band = bodyTokens.filter(t => t.y <= upperY && t.y > lowerY);
    if (band.length === 0) continue;

    const bandFullText = joinFlowTokens(band);
    const skillCodes = Array.from(new Set(bandFullText.match(SKILL_CODE_RX) || []));

    // Extract full skill description(s) from skill column
    const skillDescriptions: Array<{ codigo: string; descricao: string }> = [];
    const skillColText = joinFlowTokens(band.filter(t => t.x >= skillColMinX && t.x < skillColMaxX));
    for (const code of skillCodes) {
      const rx = new RegExp(`\\(?${code}\\)?\\s*[-–:]?\\s*([^\\n]{12,260})`, 'i');
      const m = skillColText.match(rx) || bandFullText.match(rx);
      if (m) {
        skillDescriptions.push({
          codigo: code,
          descricao: m[1].replace(/\s{2,}/g, ' ').trim(),
        });
      }
    }

    // Extract lesson numbers from the Aulas column (or fallback regex "Aulas: 1, 2, 3")
    let lessonNumbers: number[] = [];
    if (aulasHdr) {
      const aulasColText = joinFlowTokens(band.filter(t => t.x >= aulasMinX && t.x < aulasMaxX));
      lessonNumbers = parseLessonNumbersFromString(aulasColText);
    }
    if (lessonNumbers.length === 0) {
      const inlineAulas = bandFullText.match(/Aulas?\s*:?\s*([\d,\s.\-–a]+)/i);
      if (inlineAulas) {
        lessonNumbers = parseLessonNumbersFromString(inlineAulas[1]);
      }
    }

    // Extract descriptor text from Grupo 1/2/3 OR from all right-hand columns (for 2027 Farol Prova Paulista)
    let descriptorSummary = '';
    if (hasGroupCols) {
      const g1Text = joinFlowTokens(band.filter(t => t.x >= g1MinX && t.x < g2MinX));
      const g2Text = joinFlowTokens(band.filter(t => t.x >= g2MinX && t.x < g3MinX));
      const g3Text = joinFlowTokens(band.filter(t => t.x >= g3MinX));
      const parts: string[] = [];
      if (isMeaningfulDescriptor(g1Text)) parts.push(`Grupo 1: ${g1Text}`);
      if (isMeaningfulDescriptor(g2Text)) parts.push(`Grupo 2: ${g2Text}`);
      if (isMeaningfulDescriptor(g3Text)) parts.push(`Grupo 3: ${g3Text}`);
      descriptorSummary = parts.join(' | ');
    } else {
      // Generic Farol / Prova Paulista layout: capture all descriptive text to the right of Aulas / Skill column
      const descMinX = aulasHdr ? aulasMaxX : page.pageWidth * 0.42;
      const rightText = joinFlowTokens(band.filter(t => t.x >= descMinX));
      if (isMeaningfulDescriptor(rightText)) {
        descriptorSummary = rightText;
      } else if (skillDescriptions.length > 0) {
        descriptorSummary = skillDescriptions.map(s => `${s.codigo}: ${s.descricao}`).join(' | ');
      } else if (isMeaningfulDescriptor(bandFullText)) {
        descriptorSummary = bandFullText.slice(0, 450);
      }
    }

    blocks.push({
      aeCode: cur.aeCode || (bandFullText.match(/\b(AE\s*\d+)\b/i)?.[1] || '').replace(/\s+/g, '').toUpperCase(),
      skillCodes,
      skillDescriptions,
      lessonNumbers,
      descriptorSummary: descriptorSummary.slice(0, 700),
    });
  }

  return blocks;
}

/**
 * Extração 100% nativa e determinística para PDFs oficiais SEDUC-SP (sem chamada de IA / zero créditos).
 * Suporta tanto "Matriz Prova Paulista" (2026) quanto "Farol Prova Paulista" (2027) e qualquer menção à Prova Paulista.
 */
export function extractSeducSliceNatively(
  indexed: IndexedCurriculumPdf,
  anoSerie?: string,
  bimestre?: string,
  overrideYear?: number,
  overrideComponente?: string
): NativeCurriculumExtractionResult {
  const normSerie = anoSerie ? normalizeAnoSerie(anoSerie) || anoSerie.trim() : '';
  const normBim = bimestre ? normalizeBimester(bimestre) : null;

  const targetSlice =
    indexed.slices.find(s => (!normSerie || s.anoSerie === normSerie) && (!normBim || s.bimestre === normBim)) ||
    (normSerie ? indexed.slices.find(s => s.anoSerie === normSerie) : undefined) ||
    (normBim ? indexed.slices.find(s => s.bimestre === normBim) : undefined) ||
    indexed.slices[0];

  const resolvedSerie = targetSlice?.anoSerie || normSerie || '';
  const resolvedBim: BimesterCode = targetSlice?.bimestre || normBim || '1B';
  const resolvedYear = overrideYear || indexed.anoLetivo || new Date().getFullYear();
  const resolvedComp = (overrideComponente || indexed.componenteCurricular || '').trim();
  const saebApplicable = isSaebApplicableDiscipline(resolvedComp);

  const selected = targetSlice
    ? selectPagesForSlice(indexed.pages, targetSlice.anoSerie, targetSlice.bimestre)
    : { ae: [], escopo: [], provaPaulista: [], sarespSaeb: [], all: [] };

  const warnings: string[] = [];

  // 1. Parse AE Detail pages
  const aeMap = new Map<string, ParsedAeDetail>();
  const aeList: NativeExtractedSkill[] = [];
  const prevSkillMap = new Map<string, NativeExtractedSkill>();
  const cpSkillMap = new Map<string, NativeExtractedSkill>();

  for (const pg of selected.ae) {
    const parsed = parseAeDetailPage(pg);
    if (!parsed) continue;
    aeMap.set(parsed.aeCode, parsed);
    if (!aeList.some(a => a.codigo === parsed.aeCode)) {
      aeList.push({
        codigo: parsed.aeCode,
        descricao: parsed.aeDescription,
        ...(parsed.sarespDescriptor ? { focoSaresp: true, descritorSaresp: parsed.sarespDescriptor } : {}),
        ...(saebApplicable && parsed.saebDescriptor ? { focoSaeb: true, descritorSaeb: parsed.saebDescriptor } : {}),
        ...(parsed.provaPaulistaNote ? { focoProvaPaulista: true, descritorProvaPaulista: parsed.provaPaulistaNote } : {}),
      });
    }
    for (const code of parsed.prioritizedSkills) {
      if (!cpSkillMap.has(code)) {
        cpSkillMap.set(code, { codigo: code, descricao: `Habilidade priorizada (${parsed.aeCode})` });
      }
    }
    for (const code of parsed.relatedSkills) {
      if (!cpSkillMap.has(code)) {
        cpSkillMap.set(code, { codigo: code, descricao: `Habilidade relacionada (${parsed.aeCode})` });
      }
    }
    for (const code of parsed.previousSkills) {
      if (!prevSkillMap.has(code)) {
        prevSkillMap.set(code, {
          codigo: code,
          descricao: `Conhecimento prévio vinculado à ${parsed.aeCode}`,
          apoioInstrumental: true,
        });
      }
    }
  }

  // 1b. Parse dedicated SARESP / SAEB focus pages (Aprendizagens focadas em SAEB/SARESP)
  const focusBlocks: ParsedExternalFocusBlock[] = [];
  for (const pg of selected.sarespSaeb) {
    focusBlocks.push(...parseSarespSaebFocusPage(pg, saebApplicable));
  }

  // 2. Parse Prova Paulista pages (Matriz Prova Paulista OR Farol Prova Paulista)
  const ppBlocks: ParsedProvaPaulistaBlock[] = [];
  for (const pg of selected.provaPaulista) {
    const blocks = parseProvaPaulistaPage(pg);
    ppBlocks.push(...blocks);
  }

  // Enrich Currículo Paulista skills with full official descriptions found on Prova Paulista pages
  for (const blk of ppBlocks) {
    for (const sd of blk.skillDescriptions) {
      cpSkillMap.set(sd.codigo, {
        codigo: sd.codigo,
        descricao: sd.descricao,
      });
    }
  }

  // 3. Parse Escopo-Sequência pages into ordered lessons
  const rawEscopoRows: ParsedEscopoRow[] = [];
  for (const pg of selected.escopo) {
    rawEscopoRows.push(...parseEscopoPage(pg));
  }

  // If any AE was referenced in Escopo-Sequência but had no dedicated AE page in the PDF, add it from Escopo!
  for (const row of rawEscopoRows) {
    if (row.aeCode && !aeList.some(a => a.codigo === row.aeCode)) {
      const desc = row.aeFullText.replace(new RegExp(`^${row.aeCode}\\s*[-–:]?\\s*`, 'i'), '').trim();
      aeList.push({ codigo: row.aeCode, descricao: desc });
    }
    if (row.habilidadePaulista) {
      const codes = row.habilidadePaulista.match(SKILL_CODE_RX) || [];
      for (const c of codes) {
        if (!cpSkillMap.has(c)) {
          cpSkillMap.set(c, { codigo: c, descricao: row.aeCode ? `Prevista na ${row.aeCode}` : '' });
        }
      }
    }
  }

  // Enrich AEs with focus info from Prova Paulista & dedicated SARESP/SAEB pages
  for (const aeItem of aeList) {
    const aeDetail = aeMap.get(aeItem.codigo);
    const aeSkills = new Set<string>([
      ...(aeDetail?.prioritizedSkills || []),
      ...(aeDetail?.relatedSkills || []),
    ]);

    const matchingFocus = focusBlocks.filter(fb => {
      if (fb.aeCode && fb.aeCode === aeItem.codigo) return true;
      if (fb.skillCodes.length > 0 && fb.skillCodes.some(c => aeSkills.has(c))) return true;
      return false;
    });

    for (const fb of matchingFocus) {
      if (fb.isSaresp) {
        aeItem.focoSaresp = true;
        if (!aeItem.descritorSaresp && fb.descritorSaresp) aeItem.descritorSaresp = fb.descritorSaresp;
      }
      if (saebApplicable && fb.isSaeb) {
        aeItem.focoSaeb = true;
        if (!aeItem.descritorSaeb && fb.descritorSaeb) aeItem.descritorSaeb = fb.descritorSaeb;
      }
    }

    const matchingPp = ppBlocks.filter(
      blk => (blk.aeCode && blk.aeCode === aeItem.codigo) || blk.skillCodes.some(c => aeSkills.has(c))
    );
    if (matchingPp.length > 0) {
      aeItem.focoProvaPaulista = true;
      if (!aeItem.descritorProvaPaulista) {
        aeItem.descritorProvaPaulista = matchingPp
          .map(b => b.descriptorSummary)
          .filter(Boolean)
          .slice(0, 2)
          .join(' | ');
      }
    }
  }

  // 4. Assemble final lessons + cross-link Livro do Estudante, SARESP, SAEB (LP/Mat) e Prova Paulista (Matriz/Farol)
  const aulas: NativeExtractedLesson[] = rawEscopoRows
    .sort((a, b) => Number(a.numero) - Number(b.numero))
    .map(row => {
      const lessonNum = Number(row.numero);
      const aeDetail = row.aeCode ? aeMap.get(row.aeCode) : undefined;
      const aeItem = row.aeCode ? aeList.find(a => a.codigo === row.aeCode) : undefined;
      const rowSkillCodes: string[] = Array.from(row.habilidadePaulista.match(SKILL_CODE_RX) || []);

      // Match Prova Paulista blocks: (1) by explicit lesson number, (2) by skill code, (3) by AE code
      const matchedPpBlocks = ppBlocks.filter(blk => {
        if (blk.lessonNumbers.length > 0 && blk.lessonNumbers.includes(lessonNum)) return true;
        if (
          blk.lessonNumbers.length === 0 &&
          rowSkillCodes.length > 0 &&
          blk.skillCodes.some(c => rowSkillCodes.includes(c))
        ) {
          return true;
        }
        if (blk.lessonNumbers.length === 0 && blk.skillCodes.length === 0 && row.aeCode && blk.aeCode === row.aeCode) {
          return true;
        }
        return false;
      });

      const ppDescParts: string[] = [];
      for (const blk of matchedPpBlocks) {
        if (blk.descriptorSummary && !ppDescParts.includes(blk.descriptorSummary)) {
          ppDescParts.push(blk.descriptorSummary);
        }
      }
      if (row.inlineProvaPaulista && isMeaningfulDescriptor(row.inlineProvaPaulista)) {
        ppDescParts.push(row.inlineProvaPaulista);
      }
      if (ppDescParts.length === 0 && aeDetail?.provaPaulistaNote) {
        ppDescParts.push(aeDetail.provaPaulistaNote);
      }

      const descritorProvaPaulista = ppDescParts.join(' | ').trim();
      const cobrancaProvaPaulista = matchedPpBlocks.length > 0 || Boolean(descritorProvaPaulista);

      // Match dedicated SARESP / SAEB focus blocks for this lesson
      const matchedFocusBlocks = focusBlocks.filter(fb => {
        if (fb.lessonNumbers.length > 0 && fb.lessonNumbers.includes(lessonNum)) return true;
        if (fb.aeCode && row.aeCode && fb.aeCode === row.aeCode) return true;
        if (rowSkillCodes.length > 0 && fb.skillCodes.some(c => rowSkillCodes.includes(c))) return true;
        return false;
      });

      const sarespParts = new Set<string>();
      if (aeDetail?.sarespDescriptor) sarespParts.add(aeDetail.sarespDescriptor);
      if (aeItem?.descritorSaresp) sarespParts.add(aeItem.descritorSaresp);
      for (const fb of matchedFocusBlocks) {
        if (fb.isSaresp && fb.descritorSaresp) sarespParts.add(fb.descritorSaresp);
      }
      const descritorSaresp = Array.from(sarespParts).join(' | ').trim();
      const cobrancaSaresp =
        Boolean(descritorSaresp) ||
        Boolean(aeItem?.focoSaresp) ||
        matchedFocusBlocks.some(fb => fb.isSaresp);

      const saebParts = new Set<string>();
      if (saebApplicable) {
        if (aeDetail?.saebDescriptor) saebParts.add(aeDetail.saebDescriptor);
        if (aeItem?.descritorSaeb) saebParts.add(aeItem.descritorSaeb);
        for (const fb of matchedFocusBlocks) {
          if (fb.isSaeb && fb.descritorSaeb) saebParts.add(fb.descritorSaeb);
        }
      }
      const descritorSaeb = saebApplicable ? Array.from(saebParts).join(' | ').trim() : '';
      const cobrancaSaeb =
        saebApplicable &&
        (Boolean(descritorSaeb) ||
          Boolean(aeItem?.focoSaeb) ||
          matchedFocusBlocks.some(fb => fb.isSaeb));

      const livroEstudanteRef = aeDetail?.livroByBimestre[resolvedBim] || '';

      return {
        numero: row.numero,
        titulo: row.titulo,
        conteudo: row.conteudo,
        objetivos: row.objetivos,
        habilidadePaulista: row.habilidadePaulista,
        cobrancaSaresp,
        descritorSaresp,
        cobrancaSaeb,
        descritorSaeb,
        cobrancaProvaPaulista,
        descritorProvaPaulista,
        recursosSugeridos: livroEstudanteRef ? `Material Digital SEDUC · ${livroEstudanteRef}` : 'Material Digital SEDUC',
        livroEstudanteRef,
      };
    });

  // Sort AEs naturally (AE1, AE2, AE10...)
  aeList.sort((a, b) => {
    const na = Number(a.codigo.replace(/\D+/g, '')) || 999;
    const nb = Number(b.codigo.replace(/\D+/g, '')) || 999;
    return na - nb || a.codigo.localeCompare(b.codigo);
  });

  // Build concise Temas do Bimestre for Planejamento Pedagógico
  const temasBimestre = Array.from(
    new Set(
      aulas
        .map(a => a.titulo.replace(/\s*[–-]\s*Aula\s+Complementar$/i, '').trim())
        .filter(Boolean)
    )
  ).slice(0, 20);

  if (aulas.length === 0) {
    warnings.push(
      'Nenhuma linha de Escopo-Sequência foi identificada automaticamente neste recorte. Você pode conferir e adicionar as aulas manualmente abaixo.'
    );
  }
  if (selected.provaPaulista.length === 0) {
    warnings.push(
      'Nenhuma página dedicada à Prova Paulista (Matriz/Farol) foi localizada para este bimestre neste PDF.'
    );
  }

  return {
    anoLetivo: resolvedYear,
    bimestre: resolvedBim,
    anoSerie: resolvedSerie,
    componenteCurricular: resolvedComp,
    aprendizagensEssenciais: aeList,
    habilidadesPrevias: Array.from(prevSkillMap.values()),
    habilidadesCurriculoPaulista: Array.from(cpSkillMap.values()),
    temasBimestre,
    aulas,
    warnings,
    extractionEngine: 'native_pdf_parser',
    matchedPages: selected.all.length,
  };
}

// =============================================================================
// LEITOR TABULAR PADRONIZADO DA MATRIZ CURRICULAR (.xlsx / .csv / .pdf)
// Layout oficial: Área de Conhecimento | Componente Curricular | [Anos/Séries]
// =============================================================================

export interface TabularCurriculumRow {
  sheetName: string;
  areaConhecimento: string;
  blocoPedagogico: CurriculumPedagogicalBlock;
  componenteCurricular: string;
  aulasPorSerie: Record<string, number>;
}

export interface TabularCurriculumSeriesTotal {
  gradeSeries: string;
  totalAulas: number;
  componentCount: number;
  stage: 'EF' | 'EM' | 'OUTRO';
  isPei9hComplete: boolean;
}

export interface TabularCurriculumSheetSummary {
  sheetName: string;
  stage: 'EF' | 'EM' | 'OUTRO';
  seriesColumns: string[];
  rowCount: number;
  totalsBySeries: Record<string, number>;
}

export interface TabularCurriculumParseResult {
  sourceName: string;
  detectedSheets: TabularCurriculumSheetSummary[];
  ignoredSheets: Array<{ sheetName: string; reason: string }>;
  rows: TabularCurriculumRow[];
  entries: GradeCurriculumEntry[];
  importedSeries: string[];
  seriesTotals: TabularCurriculumSeriesTotal[];
  warnings: string[];
}

function normalizeMatrixHeaderText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function normalizeDisciplineIdentityKey(value: string): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

export function classifyMatrixSeriesStage(gradeSeries: string): 'EF' | 'EM' | 'OUTRO' {
  const norm = normalizeMatrixHeaderText(gradeSeries);
  if (/\b[1-3]\s*[Aªº°]?\s*SERIE\b/.test(norm) || /\bEM\b/.test(norm) || norm.includes('MEDIO')) {
    return 'EM';
  }
  if (/\b[1-9]\s*[Oº°]?\s*ANO\b/.test(norm) || /\bEF\b/.test(norm) || norm.includes('FUNDAMENTAL')) {
    return 'EF';
  }
  return 'OUTRO';
}

/**
 * Chave canônica para comparação entre formatos de série (ex: "1ª Série" === "1ª Série do EM",
 * "6º Ano" === "6º Ano EF") garantindo retrocompatibilidade total com registros de 2026.
 */
export function normalizeGradeSeriesMatchKey(raw?: unknown): string {
  const norm = normalizeMatrixHeaderText(raw);
  if (!norm) return '';

  const emMatch = norm.match(
    /\b([1-3])\s*(?:A|ª|O|º|°)?\s*(?:SERIE(?:\s*(?:DO\s*)?(?:EM|ENSINO\s*MEDIO))?|(?:EM|ENSINO\s*MEDIO))\b/
  );
  if (emMatch) return `${emMatch[1]}_EM`;

  const efMatch = norm.match(
    /\b([1-9])\s*(?:O|º|°)?\s*ANO(?:\s*(?:DO\s*)?(?:EF|ENSINO\s*FUNDAMENTAL))?\b/
  );
  if (efMatch) return `${efMatch[1]}_EF`;

  const termoMatch = norm.match(/\b([1-4])\s*(?:O|º|°)?\s*TERMO\b/);
  if (termoMatch) return `${termoMatch[1]}_TERMO`;

  return norm;
}

/**
 * Converte cabeçalhos de coluna de série para o formato canônico padronizado da Matriz Curricular:
 * - "6º Ano" .. "9º Ano" -> "6º Ano" .. "9º Ano"
 * - "1ª Série" / "1ª Série EM" / "1ª Série do EM" -> "1ª Série"
 */
export function normalizeMatrixSeriesLabel(raw: unknown): string | null {
  const original = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!original) return null;
  const norm = normalizeMatrixHeaderText(original);

  if (
    norm.includes('AREA') ||
    norm.includes('COMPONENTE') ||
    norm.includes('DISCIPLINA') ||
    norm.includes('TOTAL') ||
    norm.includes('CARGA') ||
    norm.includes('OBS') ||
    norm.includes('BLOCO') ||
    norm.includes('NOTA') ||
    norm.includes('PROFESSOR') ||
    norm.includes('DOCENTE') ||
    norm.includes('TURNO') ||
    norm.includes('HORARIO')
  ) {
    return null;
  }

  // Ensino Médio: "1ª Série", "1ª Série EM", "1ª Série do EM", "1º EM", "1ª EM"
  const emMatch = norm.match(
    /^([1-3])\s*(?:A|ª|O|º|°)?\s*(?:SERIE(?:\s*(?:DO\s*)?(?:EM|ENSINO\s*MEDIO))?|(?:EM|ENSINO\s*MEDIO))$/
  );
  if (emMatch) {
    return `${emMatch[1]}ª Série`;
  }

  // Ensino Fundamental: "6º Ano", "6º Ano EF", "6 Ano"
  const efMatch = norm.match(
    /^([1-9])\s*(?:O|º|°)?\s*ANO(?:\s*(?:DO\s*)?(?:EF|ENSINO\s*FUNDAMENTAL))?$/
  );
  if (efMatch) {
    return `${efMatch[1]}º Ano`;
  }

  // EJA / Termo (suporte adicional)
  const termoMatch = norm.match(/^([1-4])\s*(?:O|º|°)?\s*TERMO(?:\s*(?:EJA|EF|EM))?$/);
  if (termoMatch) {
    return `${termoMatch[1]}º Termo`;
  }

  return null;
}

/**
 * Infere automaticamente o bloco pedagógico com base na coluna "Área de Conhecimento":
 * - "Parte Diversificada" / "Itinerário Formativo" -> 'parte_diversificada_itinerario'
 * - Demais áreas (Linguagens, Matemática, Ciências da Natureza, Ciências Humanas, Ensino Religioso, FGB) -> 'bncc_fgb'
 */
export function inferCurriculumPedagogicalBlock(
  areaConhecimento: string
): CurriculumPedagogicalBlock {
  const norm = normalizeMatrixHeaderText(areaConhecimento);
  if (
    norm.includes('PARTE DIVERSIFICADA') ||
    norm.includes('ITINERARIO') ||
    norm.includes('APROFUNDAMENTO') ||
    norm.includes('FORMACAO TECNICA') ||
    norm.includes('ELETIVA')
  ) {
    return 'parte_diversificada_itinerario';
  }
  return 'bncc_fgb';
}

function isSummaryOrDashboardSheetName(sheetName: string): boolean {
  const norm = normalizeMatrixHeaderText(sheetName);
  return (
    norm.includes('RESUMO') ||
    norm.includes('GRAFICO') ||
    norm.includes('DASHBOARD') ||
    norm.includes('INSTRUCOES') ||
    norm.includes('CAPA') ||
    norm.includes('INDICE')
  );
}

function isTotalOrMetadataText(value: string): boolean {
  const raw = value.trim();
  if (!raw) return false;
  if (raw.startsWith('*')) return true;
  const norm = normalizeMatrixHeaderText(raw);
  return (
    norm === 'TOTAL' ||
    norm.startsWith('TOTAL ') ||
    norm.startsWith('TOTAL:') ||
    norm.startsWith('TOTAL GERAL') ||
    norm.startsWith('SUBTOTAL') ||
    norm.startsWith('CARGA HORARIA') ||
    norm.startsWith('NOTA:') ||
    norm.startsWith('OBS:') ||
    norm.startsWith('OBSERVACAO') ||
    norm.startsWith('FONTE:')
  );
}

function parseWeeklyLessonsCell(raw: unknown): { isNumeric: boolean; value: number } {
  if (raw === null || raw === undefined) {
    return { isNumeric: false, value: 0 };
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { isNumeric: false, value: 0 };
    const rounded = Math.round(raw);
    return { isNumeric: true, value: Math.max(0, Math.min(20, rounded)) };
  }
  const text = String(raw).trim();
  if (!text || /^[-–—]+$/.test(text) || /^(n\/a|na|facultativ[oa]|opcional)$/i.test(text)) {
    return { isNumeric: false, value: 0 };
  }
  const normalizedNum = text.replace(',', '.');
  if (/^\d+(?:\.\d+)?$/.test(normalizedNum)) {
    const parsed = Number(normalizedNum);
    if (Number.isFinite(parsed)) {
      return { isNumeric: true, value: Math.max(0, Math.min(20, Math.round(parsed))) };
    }
  }
  return { isNumeric: false, value: 0 };
}

function isAreaColumnHeader(norm: string): boolean {
  return (
    norm === 'AREA DE CONHECIMENTO' ||
    norm === 'AREA DO CONHECIMENTO' ||
    norm === 'AREA' ||
    norm.startsWith('AREA DE CONHECIMENTO') ||
    norm.startsWith('AREA DO CONHECIMENTO')
  );
}

function isComponentColumnHeader(norm: string): boolean {
  return (
    norm === 'COMPONENTE CURRICULAR' ||
    norm === 'COMPONENTES CURRICULARES' ||
    norm === 'COMPONENTE' ||
    norm === 'DISCIPLINA' ||
    norm === 'DISCIPLINAS' ||
    norm.startsWith('COMPONENTE CURRICULAR')
  );
}

interface DetectedTabularHeader {
  headerRowIdx: number;
  areaColIdx: number;
  componentColIdx: number;
  seriesColumns: Array<{ colIdx: number; label: string }>;
}

function detectTabularCurriculumHeader(rows: unknown[][]): DetectedTabularHeader | null {
  const maxScan = Math.min(rows.length, 25);
  for (let r = 0; r < maxScan; r++) {
    const row = Array.isArray(rows[r]) ? rows[r] : [];
    let areaColIdx = -1;
    let componentColIdx = -1;
    const seriesColumns: Array<{ colIdx: number; label: string }> = [];
    const seenSeries = new Set<string>();

    for (let c = 0; c < row.length; c++) {
      const norm = normalizeMatrixHeaderText(row[c]);
      if (!norm) continue;
      if (areaColIdx === -1 && isAreaColumnHeader(norm)) {
        areaColIdx = c;
        continue;
      }
      if (componentColIdx === -1 && isComponentColumnHeader(norm)) {
        componentColIdx = c;
        continue;
      }
      const seriesLabel = normalizeMatrixSeriesLabel(row[c]);
      if (seriesLabel && !seenSeries.has(seriesLabel)) {
        seenSeries.add(seriesLabel);
        seriesColumns.push({ colIdx: c, label: seriesLabel });
      }
    }

    if (areaColIdx >= 0 && componentColIdx >= 0 && seriesColumns.length > 0) {
      return {
        headerRowIdx: r,
        areaColIdx,
        componentColIdx,
        seriesColumns,
      };
    }
  }
  return null;
}

/**
 * Lê múltiplas abas tabulares no layout padrão:
 * "Área de Conhecimento | Componente Curricular | [Anos/Séries]"
 * Ignora abas de resumo/gráficos, linhas TOTAL, vazias e notas de rodapé (*).
 */
export function parseTabularCurriculumSheets(
  sheets: Array<{ name: string; rows: unknown[][] }>,
  sourceName: string,
  anoLetivo?: number,
  schoolId?: string
): TabularCurriculumParseResult {
  const detectedSheets: TabularCurriculumSheetSummary[] = [];
  const ignoredSheets: Array<{ sheetName: string; reason: string }> = [];
  const parsedRows: TabularCurriculumRow[] = [];
  const warnings: string[] = [];

  // Mapa para consolidar entradas sem duplicar (gradeSeries + componente preservando Língua Inglesa vs Inglês (Itinerário))
  const entryMap = new Map<string, GradeCurriculumEntry>();
  const importedSeriesSet = new Set<string>();

  for (const sheet of sheets) {
    const sheetName = (sheet.name || 'Planilha').trim();
    const rawRows = Array.isArray(sheet.rows) ? sheet.rows : [];

    if (isSummaryOrDashboardSheetName(sheetName)) {
      ignoredSheets.push({
        sheetName,
        reason: 'Aba de resumo/gráficos ignorada automaticamente.',
      });
      continue;
    }

    const header = detectTabularCurriculumHeader(rawRows);
    if (!header) {
      ignoredSheets.push({
        sheetName,
        reason:
          'Sem cabeçalho padrão ("Área de Conhecimento" | "Componente Curricular" | séries).',
      });
      continue;
    }

    let lastValidArea = '';
    const totalsBySeries: Record<string, number> = {};
    for (const sc of header.seriesColumns) {
      totalsBySeries[sc.label] = 0;
    }
    let sheetRowCount = 0;

    for (let r = header.headerRowIdx + 1; r < rawRows.length; r++) {
      const row = Array.isArray(rawRows[r]) ? rawRows[r] : [];
      const nonEmptyValues = row
        .map(cell => String(cell ?? '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);

      // Ignora linha totalmente vazia
      if (nonEmptyValues.length === 0) continue;

      const areaRaw = String(row[header.areaColIdx] ?? '')
        .replace(/\s+/g, ' ')
        .trim();
      const compRaw = String(row[header.componentColIdx] ?? '')
        .replace(/\s+/g, ' ')
        .trim();

      // Ignora notas de rodapé iniciadas por '*' em qualquer coluna relevante
      if (
        nonEmptyValues[0].startsWith('*') ||
        areaRaw.startsWith('*') ||
        compRaw.startsWith('*')
      ) {
        continue;
      }

      // Ignora linhas de totalização / subtotal / carga horária
      if (
        isTotalOrMetadataText(areaRaw) ||
        isTotalOrMetadataText(compRaw) ||
        isTotalOrMetadataText(nonEmptyValues[0])
      ) {
        continue;
      }

      if (areaRaw) {
        lastValidArea = areaRaw;
      }

      if (!compRaw) continue;

      // Lê as colunas de séries tratando células vazias como 0 aulas semanais
      const aulasPorSerie: Record<string, number> = {};
      let hasAnyNumericSeriesCell = false;
      let rowTotalLessons = 0;

      for (const sc of header.seriesColumns) {
        const parsedCell = parseWeeklyLessonsCell(row[sc.colIdx]);
        if (parsedCell.isNumeric) {
          hasAnyNumericSeriesCell = true;
        }
        aulasPorSerie[sc.label] = parsedCell.value;
        rowTotalLessons += parsedCell.value;
      }

      // Permite componente facultativo explícito com 0 aulas (ex: "Ensino Religioso | Ensino Religioso* | '' ...")
      // somente quando há Área de Conhecimento explícita na própria linha e texto curto de componente;
      // linhas de observação/rodapé sem valores numéricos continuam ignoradas.
      const isExplicitZeroComponent =
        Boolean(areaRaw) && compRaw.length <= 80 && !compRaw.includes(':');
      if (!hasAnyNumericSeriesCell && !isExplicitZeroComponent) {
        continue;
      }

      const resolvedArea = areaRaw || lastValidArea || 'Formação Geral Básica';
      const blocoPedagogico = inferCurriculumPedagogicalBlock(resolvedArea);

      // Mantém grafia limpa preservando integralmente distinções como "Língua Inglesa" vs "Inglês (Itinerário)"
      const cleanComponent = compRaw.replace(/\s+/g, ' ').trim();

      parsedRows.push({
        sheetName,
        areaConhecimento: resolvedArea,
        blocoPedagogico,
        componenteCurricular: cleanComponent,
        aulasPorSerie,
      });

      sheetRowCount += 1;

      for (const sc of header.seriesColumns) {
        const weeklyLessons = aulasPorSerie[sc.label] || 0;
        totalsBySeries[sc.label] = (totalsBySeries[sc.label] || 0) + weeklyLessons;
        importedSeriesSet.add(sc.label);

        // Para componentes ofertados em parte das séries (ex: Arte só na 1ª Série), ignora células vazias (0) nas demais;
        // para componentes facultativos com 0 em todas as séries (ex: Ensino Religioso*), preserva com aulasSemanais: 0.
        if (weeklyLessons <= 0 && rowTotalLessons > 0) continue;

        const key = `${normalizeGradeSeriesMatchKey(sc.label)}|${normalizeDisciplineIdentityKey(
          cleanComponent
        )}`;
        const prev = entryMap.get(key);
        if (prev) {
          prev.weeklyLessons = weeklyLessons;
          prev.aulasSemanais = weeklyLessons;
          prev.componenteCurricular = cleanComponent;
          prev.discipline = cleanComponent;
          prev.areaConhecimento = resolvedArea;
          prev.blocoPedagogico = blocoPedagogico;
          if (anoLetivo) prev.anoLetivo = anoLetivo;
          if (schoolId) prev.schoolId = schoolId;
        } else {
          entryMap.set(key, {
            id: `gc-imp-${Date.now()}-${entryMap.size}-${Math.random().toString(36).slice(2, 5)}`,
            ...(schoolId ? { schoolId } : {}),
            gradeSeries: sc.label,
            areaConhecimento: resolvedArea,
            componenteCurricular: cleanComponent,
            discipline: cleanComponent,
            aulasSemanais: weeklyLessons,
            weeklyLessons,
            blocoPedagogico,
            ...(anoLetivo ? { anoLetivo } : {}),
          });
        }
      }
    }

    if (sheetRowCount === 0) {
      ignoredSheets.push({
        sheetName,
        reason: 'Cabeçalho detectado, porém sem linhas válidas de componentes curriculares.',
      });
      continue;
    }

    const stages = new Set(header.seriesColumns.map(sc => classifyMatrixSeriesStage(sc.label)));
    const sheetStage: 'EF' | 'EM' | 'OUTRO' =
      stages.size === 1 ? Array.from(stages)[0] : 'OUTRO';

    detectedSheets.push({
      sheetName,
      stage: sheetStage,
      seriesColumns: header.seriesColumns.map(sc => sc.label),
      rowCount: sheetRowCount,
      totalsBySeries,
    });
  }

  const importedSeries = Array.from(importedSeriesSet).sort((a, b) => {
    const stageA = classifyMatrixSeriesStage(a);
    const stageB = classifyMatrixSeriesStage(b);
    if (stageA !== stageB) {
      const order: Record<'EF' | 'EM' | 'OUTRO', number> = { EF: 0, EM: 1, OUTRO: 2 };
      return order[stageA] - order[stageB];
    }
    return a.localeCompare(b, 'pt-BR', { numeric: true });
  });

  const entries = Array.from(entryMap.values()).sort((a, b) => {
    const sCmp = a.gradeSeries.localeCompare(b.gradeSeries, 'pt-BR', { numeric: true });
    if (sCmp !== 0) return sCmp;
    return (a.componenteCurricular || a.discipline).localeCompare(
      b.componenteCurricular || b.discipline,
      'pt-BR'
    );
  });

  const seriesTotals: TabularCurriculumSeriesTotal[] = importedSeries.map(series => {
    const seriesKey = normalizeGradeSeriesMatchKey(series);
    const seriesEntries = entries.filter(
      e => normalizeGradeSeriesMatchKey(e.gradeSeries) === seriesKey
    );
    const totalAulas = seriesEntries.reduce(
      (sum, e) => sum + (e.aulasSemanais ?? e.weeklyLessons ?? 0),
      0
    );
    return {
      gradeSeries: series,
      totalAulas,
      componentCount: seriesEntries.length,
      stage: classifyMatrixSeriesStage(series),
      isPei9hComplete: totalAulas === 40,
    };
  });

  if (detectedSheets.length === 0) {
    warnings.push(
      'Nenhuma aba compatível com o modelo padrão ("Área de Conhecimento | Componente Curricular | Séries") foi encontrada no arquivo.'
    );
  } else {
    const non40 = seriesTotals.filter(st => st.totalAulas !== 40);
    if (non40.length > 0) {
      warnings.push(
        `Atenção: ${non40
          .map(s => `${s.gradeSeries} (${s.totalAulas} aulas)`)
          .join(', ')} não somam 40 aulas semanais (padrão PEI 9h). Confira antes de confirmar.`
      );
    }
  }

  return {
    sourceName,
    detectedSheets,
    ignoredSheets,
    rows: parsedRows,
    entries,
    importedSeries,
    seriesTotals,
    warnings,
  };
}

interface PdfColumnAnchor {
  label: string;
  xStart: number;
  xCenter: number;
  xEnd: number;
}

function groupPdfTokensByVisualRow(tokens: PdfTextToken[], yTolerance = 4.5): PdfTextToken[][] {
  if (tokens.length === 0) return [];
  const sorted = [...tokens].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: PdfTextToken[][] = [];

  for (const token of sorted) {
    const clean = token.str.replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow[0].y - token.y) <= yTolerance) {
      lastRow.push({ ...token, str: clean });
    } else {
      rows.push([{ ...token, str: clean }]);
    }
  }

  for (const r of rows) {
    r.sort((a, b) => a.x - b.x);
  }
  return rows;
}

function mergeAdjacentPdfHeaderTokens(rowTokens: PdfTextToken[], maxGap = 14): PdfTextToken[] {
  if (rowTokens.length === 0) return [];
  const merged: PdfTextToken[] = [];
  for (const tok of rowTokens) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const prevRight = prev.x + Math.max(prev.width || 0, prev.str.length * 4.5);
      const gap = tok.x - prevRight;
      if (gap >= -4 && gap <= maxGap) {
        prev.str = `${prev.str} ${tok.str}`.replace(/\s+/g, ' ').trim();
        prev.width = Math.max(prev.width, tok.x + (tok.width || 0) - prev.x);
        continue;
      }
    }
    merged.push({ ...tok });
  }
  return merged;
}

function detectPdfHeaderAnchors(visualRows: PdfTextToken[][]): {
  headerRowIndex: number;
  anchors: PdfColumnAnchor[];
} | null {
  for (let i = 0; i < Math.min(visualRows.length, 30); i++) {
    const candidates = mergeAdjacentPdfHeaderTokens(visualRows[i], 14);
    let areaTok: PdfTextToken | null = null;
    let compTok: PdfTextToken | null = null;
    const seriesToks: Array<{ tok: PdfTextToken; label: string }> = [];

    for (const tok of candidates) {
      const norm = normalizeMatrixHeaderText(tok.str);
      if (!areaTok && isAreaColumnHeader(norm)) {
        areaTok = tok;
        continue;
      }
      if (!compTok && isComponentColumnHeader(norm)) {
        compTok = tok;
        continue;
      }
      const sLabel = normalizeMatrixSeriesLabel(tok.str);
      if (sLabel && !seriesToks.some(st => st.label === sLabel)) {
        seriesToks.push({ tok, label: sLabel });
      }
    }

    // Fallback se "Área de Conhecimento" e "Componente Curricular" vieram quebrados em 2 linhas
    if ((!areaTok || !compTok) && i + 1 < visualRows.length && seriesToks.length === 0) {
      const combined = mergeAdjacentPdfHeaderTokens(
        [...visualRows[i], ...visualRows[i + 1]].sort((a, b) => a.x - b.x),
        10
      );
      for (const tok of combined) {
        const norm = normalizeMatrixHeaderText(tok.str);
        if (!areaTok && isAreaColumnHeader(norm)) areaTok = tok;
        else if (!compTok && isComponentColumnHeader(norm)) compTok = tok;
        else {
          const sLabel = normalizeMatrixSeriesLabel(tok.str);
          if (sLabel && !seriesToks.some(st => st.label === sLabel)) {
            seriesToks.push({ tok, label: sLabel });
          }
        }
      }
    }

    if (areaTok && compTok && seriesToks.length > 0) {
      const ordered = [
        { label: 'Área de Conhecimento', tok: areaTok },
        { label: 'Componente Curricular', tok: compTok },
        ...seriesToks.map(s => ({ label: s.label, tok: s.tok })),
      ].sort((a, b) => a.tok.x - b.tok.x);

      const anchors: PdfColumnAnchor[] = ordered.map((item, idx) => {
        const xCenter = item.tok.x + Math.max(item.tok.width || 0, 12) / 2;
        const prevItem = ordered[idx - 1];
        const nextItem = ordered[idx + 1];
        const xStart = prevItem
          ? idx <= 2
            ? item.tok.x - 10
            : (prevItem.tok.x + Math.max(prevItem.tok.width || 0, 12) + item.tok.x) / 2
          : -Infinity;
        const xEnd = nextItem
          ? idx < 2
            ? nextItem.tok.x - 10
            : (item.tok.x + Math.max(item.tok.width || 0, 12) + nextItem.tok.x) / 2
          : Infinity;
        return {
          label: item.label,
          xStart,
          xCenter,
          xEnd,
        };
      });

      return { headerRowIndex: i, anchors };
    }
  }
  return null;
}

function mapPdfVisualRowToCells(rowTokens: PdfTextToken[], anchors: PdfColumnAnchor[]): string[] {
  const cells = anchors.map(() => '');
  for (const tok of rowTokens) {
    const tokCenter = tok.x + Math.max(tok.width || 0, 4) / 2;
    let bestIdx = anchors.findIndex(a => tokCenter >= a.xStart && tokCenter < a.xEnd);
    if (bestIdx < 0) {
      let minDist = Infinity;
      for (let i = 0; i < anchors.length; i++) {
        const dist = Math.abs(tokCenter - anchors[i].xCenter);
        if (dist < minDist) {
          minDist = dist;
          bestIdx = i;
        }
      }
    }
    if (bestIdx >= 0) {
      cells[bestIdx] = cells[bestIdx] ? `${cells[bestIdx]} ${tok.str}` : tok.str;
    }
  }
  return cells.map(c => c.replace(/\s+/g, ' ').trim());
}

/**
 * Reconstrói tabelas no layout oficial ("Área de Conhecimento | Componente Curricular | Séries")
 * a partir dos tokens de páginas de um PDF exportado da planilha oficial.
 */
export function extractTabularCurriculumRowsFromPdfPages(
  pages: Array<{ pageNumber: number; tokens: PdfTextToken[] }>,
  fileName: string,
  anoLetivo?: number,
  schoolId?: string
): TabularCurriculumParseResult {
  const logicalSheets: Array<{ name: string; rows: unknown[][] }> = [];
  let activeAnchors: PdfColumnAnchor[] | null = null;
  let activeSheetRows: unknown[][] | null = null;

  for (const page of pages) {
    const visualRows = groupPdfTokensByVisualRow(page.tokens);
    if (visualRows.length === 0) continue;

    const detected = detectPdfHeaderAnchors(visualRows);
    if (detected) {
      const stageGuess = detected.anchors.some(
        a => classifyMatrixSeriesStage(a.label) === 'EM'
      )
        ? 'Ensino Médio'
        : detected.anchors.some(a => classifyMatrixSeriesStage(a.label) === 'EF')
        ? 'Ensino Fundamental'
        : `Página ${page.pageNumber}`;

      // Evita duplicar nome se duas páginas têm o mesmo estágio
      const existingSameName = logicalSheets.some(s => s.name === stageGuess);
      const sheetName = existingSameName ? `${stageGuess} (Pág. ${page.pageNumber})` : stageGuess;

      activeAnchors = detected.anchors;
      activeSheetRows = [detected.anchors.map(a => a.label)];
      logicalSheets.push({ name: sheetName, rows: activeSheetRows });

      for (let r = detected.headerRowIndex + 1; r < visualRows.length; r++) {
        const mapped = mapPdfVisualRowToCells(visualRows[r], activeAnchors);
        if (mapped.some(Boolean)) {
          activeSheetRows.push(mapped);
        }
      }
    } else if (activeAnchors && activeSheetRows) {
      // Continuação da tabela na página seguinte sem repetir cabeçalho
      for (const vRow of visualRows) {
        const mapped = mapPdfVisualRowToCells(vRow, activeAnchors);
        if (mapped.some(Boolean)) {
          activeSheetRows.push(mapped);
        }
      }
    }
  }

  if (logicalSheets.length === 0) {
    return parseTabularCurriculumSheets(
      [{ name: fileName || 'PDF', rows: [] }],
      fileName,
      anoLetivo,
      schoolId
    );
  }

  return parseTabularCurriculumSheets(logicalSheets, fileName, anoLetivo, schoolId);
}

/**
 * Lê um PDFDocument do PDF.js 100% no navegador e extrai a Matriz Curricular tabular.
 */
export async function extractTabularCurriculumFromPdfDoc(
  pdfDoc: any,
  fileName: string,
  anoLetivo?: number,
  schoolId?: string
): Promise<TabularCurriculumParseResult> {
  const totalPages = Number(pdfDoc?.numPages) || 0;
  const pages: Array<{ pageNumber: number; tokens: PdfTextToken[] }> = [];

  try {
    for (let p = 1; p <= totalPages; p++) {
      const page = await pdfDoc.getPage(p);
      const content = await page.getTextContent();
      const tokens = extractTokensFromItems(content.items || []);
      pages.push({ pageNumber: p, tokens });
      if (typeof page.cleanup === 'function') {
        page.cleanup();
      }
    }
  } finally {
    try {
      if (typeof pdfDoc?.destroy === 'function') {
        await pdfDoc.destroy();
      }
    } catch {
      // ignora erro de cleanup
    }
  }

  return extractTabularCurriculumRowsFromPdfPages(pages, fileName, anoLetivo, schoolId);
}

/**
 * Mesclagem segura (EF + EM):
 * - Substitui APENAS as séries presentes em `importedSeries` no `anoLetivo` ativo;
 * - Preserva intactas as séries de outra etapa (ex: importar EM não apaga EF e vice-versa)
 *   e os registros de outros anos letivos;
 * - Preserva `usesEquipment` / `equipmentType` já configurados em componentes correspondentes.
 */
export function mergeGradeCurriculumEntries(
  existing: GradeCurriculumEntry[],
  imported: GradeCurriculumEntry[],
  importedSeries: string[],
  anoLetivo: number,
  schoolId?: string
): GradeCurriculumEntry[] {
  const importedSeriesKeySet = new Set(
    importedSeries.map(s => normalizeGradeSeriesMatchKey(s)).filter(Boolean)
  );

  // Mapa de metadados legados de equipamentos já configurados no ano letivo selecionado
  const existingEquipmentMap = new Map<
    string,
    { usesEquipment?: boolean; equipmentType?: string }
  >();
  for (const item of existing) {
    if (!matchesAcademicYear(item.anoLetivo, anoLetivo)) continue;
    const key = `${normalizeGradeSeriesMatchKey(item.gradeSeries)}|${normalizeDisciplineIdentityKey(
      item.componenteCurricular || item.discipline
    )}`;
    if (item.usesEquipment || item.equipmentType) {
      existingEquipmentMap.set(key, {
        usesEquipment: item.usesEquipment,
        equipmentType: item.equipmentType,
      });
    }
  }

  // Preserva registros de outros anos letivos e de séries não presentes nesta importação (ex: EM ao importar EF)
  const preserved = existing.filter(item => {
    if (!matchesAcademicYear(item.anoLetivo, anoLetivo)) return true;
    const seriesKey = normalizeGradeSeriesMatchKey(item.gradeSeries);
    return !importedSeriesKeySet.has(seriesKey);
  });

  const stampedImported: GradeCurriculumEntry[] = imported.map(item => {
    const cleanName = (item.componenteCurricular || item.discipline).trim();
    const lessons = Math.max(0, Math.round(item.aulasSemanais ?? item.weeklyLessons ?? 0));
    const key = `${normalizeGradeSeriesMatchKey(item.gradeSeries)}|${normalizeDisciplineIdentityKey(
      cleanName
    )}`;
    const prevEq = existingEquipmentMap.get(key);
    return {
      ...item,
      ...(schoolId ? { schoolId } : {}),
      componenteCurricular: cleanName,
      discipline: cleanName,
      aulasSemanais: lessons,
      weeklyLessons: lessons,
      anoLetivo,
      usesEquipment: item.usesEquipment ?? prevEq?.usesEquipment,
      equipmentType: item.equipmentType ?? prevEq?.equipmentType,
    };
  });

  return [...preserved, ...stampedImported];
}

