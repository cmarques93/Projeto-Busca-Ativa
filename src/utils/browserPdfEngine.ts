import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerAssetUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { SchoolBimester, SchoolCalendarEvent, SchoolCalendarEventType } from '../types';
import { detectEquivalentWeekdayFromText } from './calendarUtils';
import {
  type BimesterCode,
  type IndexedCurriculumPdf,
  type NativeCurriculumExtractionResult,
  type NativeExtractedLesson,
  type NativeExtractedSkill,
  type PdfIndexProgressEvent,
  type TabularCurriculumParseResult,
  extractPdfSlidesFromPdfDoc,
  extractTabularCurriculumFromPdfDoc,
  indexPrioritizedCurriculumFromPdfDoc,
  isSaebApplicableDiscipline,
  normalizeAnoSerie,
  normalizeBimester,
} from './curriculumPdfCore';

let workerConfigured = false;
let preferInlineWorkerFallback = false;

function resolveViteWorkerUrl(): string {
  if (typeof pdfWorkerAssetUrl === 'string' && pdfWorkerAssetUrl.trim()) {
    return pdfWorkerAssetUrl;
  }
  try {
    return new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
  } catch {
    return `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;
  }
}

function getCdnWorkerUrl(): string {
  return `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsLib.version}/build/pdf.worker.min.mjs`;
}

function ensureWorkerConfigured(): void {
  if (workerConfigured) return;
  workerConfigured = true;
  if (pdfjsLib.GlobalWorkerOptions) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = resolveViteWorkerUrl();
  }
}

function isPdfDataCorruptionError(err: unknown): boolean {
  const name = String((err as any)?.name || '');
  const msg = String((err as any)?.message || '');
  return (
    name === 'InvalidPDFException' ||
    name === 'PasswordException' ||
    name === 'MissingPDFException' ||
    /invalid pdf structure|password|corrupt|not a pdf/i.test(msg)
  );
}

/**
 * Abre um PDF 100% localmente no navegador a partir de bytes (ArrayBuffer),
 * com 3 níveis de resiliência para o worker do PDF.js:
 *  1. Worker empacotado pelo Vite (`?url` / `new URL(..., import.meta.url)`)
 *  2. CDN correspondente à versão exata instalada (`pdfjsLib.version`)
 *  3. Fallback seguro em memória (`globalThis.pdfjsWorker`), caso o worker externo
 *     falhe por bloqueio de rede, CSP ou fallback HTML HTTP 200.
 */
async function openPdfDocumentInBrowser(arrayBuffer: ArrayBuffer): Promise<any> {
  ensureWorkerConfigured();

  const tryOpen = async (): Promise<any> => {
    // Clona os bytes a cada tentativa porque o PDF.js transfere/desanexa o buffer ao Worker
    const data = new Uint8Array(arrayBuffer.slice(0));
    const loadingTask = pdfjsLib.getDocument({
      data,
      useSystemFonts: true,
      disableFontFace: true,
      verbosity: 0,
    });
    return loadingTask.promise;
  };

  const openWithInlineFallback = async (): Promise<any> => {
    const workerModule = await import('pdfjs-dist/build/pdf.worker.min.mjs');
    (globalThis as any).pdfjsWorker = workerModule;
    preferInlineWorkerFallback = true;
    return tryOpen();
  };

  if (preferInlineWorkerFallback) {
    return openWithInlineFallback();
  }

  // Tentativa 1: Worker local empacotado pelo Vite
  try {
    pdfjsLib.GlobalWorkerOptions.workerSrc = resolveViteWorkerUrl();
    return await tryOpen();
  } catch (err1) {
    if (isPdfDataCorruptionError(err1)) {
      throw err1;
    }

    // Tentativa 2: CDN na versão exata de pdfjs-dist
    try {
      pdfjsLib.GlobalWorkerOptions.workerSrc = getCdnWorkerUrl();
      return await tryOpen();
    } catch (err2) {
      if (isPdfDataCorruptionError(err2)) {
        throw err2;
      }

      // Tentativa 3: Fallback seguro sem Worker externo (execução direta via globalThis.pdfjsWorker)
      try {
        return await openWithInlineFallback();
      } catch (err3: any) {
        const msg = err3?.message || (err1 as any)?.message || 'Falha ao decodificar o PDF no navegador.';
        throw new Error(`Não foi possível abrir o PDF localmente no navegador: ${msg}`);
      }
    }
  }
}

/**
 * Lê e indexa o Guia do Currículo Priorizado (80 a 200+ páginas) 100% no navegador,
 * sem qualquer chamada /api, emitindo progresso real página a página.
 */
export async function indexCurriculumPdfInBrowser(
  fileOrBuffer: File | ArrayBuffer,
  fileName: string,
  onProgress?: (event: PdfIndexProgressEvent) => void
): Promise<IndexedCurriculumPdf> {
  const arrayBuffer =
    fileOrBuffer instanceof ArrayBuffer ? fileOrBuffer : await fileOrBuffer.arrayBuffer();
  const pdfDoc = await openPdfDocumentInBrowser(arrayBuffer);
  return indexPrioritizedCurriculumFromPdfDoc(pdfDoc, fileName, onProgress);
}

/**
 * Extrai os slides (páginas) de um PDF do Material Digital SEDUC-SP 100% no navegador,
 * preservando colunas de Conteúdos/Objetivos e reportando progresso por slide.
 */
export async function extractMaterialDigitalSlidesInBrowser(
  blobOrBuffer: Blob | ArrayBuffer,
  onSlideProgress?: (current: number, total: number) => void
): Promise<Array<{ pageNumber: number; text: string }>> {
  const arrayBuffer =
    blobOrBuffer instanceof ArrayBuffer ? blobOrBuffer : await blobOrBuffer.arrayBuffer();
  const pdfDoc = await openPdfDocumentInBrowser(arrayBuffer);
  return extractPdfSlidesFromPdfDoc(pdfDoc, onSlideProgress);
}

/**
 * Extrai a Matriz Curricular tabular (Área de Conhecimento | Componente Curricular | Séries)
 * de um arquivo PDF 100% no navegador.
 */
export async function extractTabularCurriculumFromPdfInBrowser(
  fileOrBuffer: File | ArrayBuffer,
  fileName: string,
  anoLetivo?: number,
  schoolId?: string
): Promise<TabularCurriculumParseResult> {
  const arrayBuffer =
    fileOrBuffer instanceof ArrayBuffer ? fileOrBuffer : await fileOrBuffer.arrayBuffer();
  const pdfDoc = await openPdfDocumentInBrowser(arrayBuffer);
  return extractTabularCurriculumFromPdfDoc(pdfDoc, fileName, anoLetivo, schoolId);
}

/**
 * Fallback local para PDFs com texto legível cujo layout não segue o padrão de recortes
 * multi-série da SEDUC-SP (sem depender de rotas /api).
 */
export function extractGenericTextPdfLocally(params: {
  indexed: IndexedCurriculumPdf;
  anoLetivo: number;
  bimestre: BimesterCode;
  anoSerie?: string;
  componenteCurricular?: string;
}): NativeCurriculumExtractionResult {
  const { indexed, anoLetivo, bimestre } = params;
  const fullText = indexed.pages.map(p => p.text).join('\n');
  const resolvedSerie =
    params.anoSerie?.trim() ||
    normalizeAnoSerie(fullText) ||
    normalizeAnoSerie(indexed.fileName) ||
    '7º Ano';
  const resolvedDiscipline =
    params.componenteCurricular?.trim() ||
    indexed.componenteCurricular ||
    'História';
  const saebAllowed = isSaebApplicableDiscipline(resolvedDiscipline);

  const skillMap = new Map<string, NativeExtractedSkill>();
  const aeMap = new Map<string, NativeExtractedSkill>();
  const aulas: NativeExtractedLesson[] = [];

  const lines = fullText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    const aeMatch = line.match(/\b(AE\s*\d{1,2})\b\s*[-–—:]?\s*(.*)/i);
    if (aeMatch) {
      const code = aeMatch[1].replace(/\s+/g, '').toUpperCase();
      const desc = (aeMatch[2] || '').trim();
      if (!aeMap.has(code) && desc.length >= 8) {
        aeMap.set(code, { codigo: code, descricao: desc });
      }
    }

    const habMatch = line.match(/\b((?:EF|EM)\d{2}[A-Z]{2,4}\d{2}[A-Z]?)\b\s*[-–—:)]?\s*(.*)/);
    if (habMatch) {
      const code = habMatch[1].toUpperCase();
      const desc = (habMatch[2] || '').trim();
      if (!skillMap.has(code)) {
        skillMap.set(code, {
          codigo: code,
          descricao: desc || `Habilidade ${code} do Currículo Paulista.`,
          focoSaresp: /\bsaresp\b/i.test(line),
          focoSaeb: saebAllowed && /\bsaeb\b/i.test(line),
          focoProvaPaulista: /prova\s+paulista/i.test(line),
        });
      }
    }

    const aulaMatch = line.match(/^Aula\s*(\d{1,2})\s*[-–—:]\s*(.+)/i);
    if (aulaMatch) {
      const num = String(Number(aulaMatch[1])).padStart(2, '0');
      const titulo = aulaMatch[2].trim();
      if (!aulas.some(a => a.numero === num)) {
        const habInLine = line.match(/\b((?:EF|EM)\d{2}[A-Z]{2,4}\d{2}[A-Z]?)\b/);
        aulas.push({
          numero: num,
          titulo,
          conteudo: titulo,
          objetivos: '',
          habilidadePaulista: habInLine ? habInLine[1].toUpperCase() : '',
          cobrancaSaresp: /\bsaresp\b/i.test(line),
          descritorSaresp: '',
          cobrancaSaeb: saebAllowed && /\bsaeb\b/i.test(line),
          descritorSaeb: '',
          cobrancaProvaPaulista: /prova\s+paulista/i.test(line),
          descritorProvaPaulista: '',
          recursosSugeridos: '',
          livroEstudanteRef: '',
        });
      }
    }
  }

  const warnings: string[] = [];
  if (indexed.isScanned) {
    warnings.push(
      'Este PDF parece ter sido digitalizado como imagem (sem camada de texto selecionável). Revise os campos manualmente ou importe a versão oficial em PDF pesquisável/Excel.'
    );
  } else {
    warnings.push(
      'Layout fora do padrão multi-recorte SEDUC-SP: a leitura foi realizada localmente em modo de compatibilidade. Confira os campos abaixo antes de publicar.'
    );
  }

  return {
    anoLetivo: indexed.anoLetivo || anoLetivo,
    bimestre,
    anoSerie: resolvedSerie,
    componenteCurricular: resolvedDiscipline,
    aprendizagensEssenciais: Array.from(aeMap.values()),
    habilidadesPrevias: [],
    habilidadesCurriculoPaulista: Array.from(skillMap.values()),
    temasBimestre: [],
    aulas,
    warnings,
    extractionEngine: 'native_pdf_parser',
    matchedPages: indexed.totalPages,
  };
}

function normalizeHeaderKey(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function detectDisciplineFromText(text: string): string {
  const candidates = [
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
  ];
  const norm = normalizeHeaderKey(text);
  for (const disc of candidates) {
    if (norm.includes(normalizeHeaderKey(disc))) {
      return disc === 'Língua Inglesa' ? 'Inglês' : disc;
    }
  }
  return '';
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

export function parseCsvTextToRows(csvText: string): string[][] {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter(l => l.trim().length > 0);
  if (lines.length === 0) return [];
  const sample = lines[0];
  const delimiter = (sample.match(/;/g)?.length || 0) >= (sample.match(/,/g)?.length || 0) ? ';' : ',';
  return lines.map(l => parseCsvLine(l, delimiter));
}

/**
 * Parser 100% local no navegador para planilhas Excel/CSV do Guia do Currículo Priorizado
 * (elimina a necessidade da rota /api/planning/parse-prioritized-curriculum).
 */
export function parseCurriculumSpreadsheetInBrowser(params: {
  fileName: string;
  sheets: Array<{ name: string; rows: string[][] }>;
  anoLetivo: number;
  bimestre: BimesterCode;
  anoSerie?: string;
  componenteCurricular?: string;
}): NativeCurriculumExtractionResult {
  const { fileName, sheets, anoLetivo, bimestre } = params;
  const allSampleText = [
    fileName,
    ...sheets.map(s => `${s.name}\n${s.rows.slice(0, 10).map(r => r.join(' ')).join('\n')}`),
  ].join('\n');

  const resolvedSerie =
    params.anoSerie?.trim() ||
    normalizeAnoSerie(allSampleText) ||
    '7º Ano';
  const resolvedBim =
    params.bimestre ||
    normalizeBimester(allSampleText) ||
    '1B';
  const resolvedDiscipline =
    params.componenteCurricular?.trim() ||
    detectDisciplineFromText(allSampleText) ||
    'História';
  const saebAllowed = isSaebApplicableDiscipline(resolvedDiscipline);

  const aeMap = new Map<string, NativeExtractedSkill>();
  const prevSkillMap = new Map<string, NativeExtractedSkill>();
  const paulistaSkillMap = new Map<string, NativeExtractedSkill>();
  const temasSet = new Set<string>();
  const aulas: NativeExtractedLesson[] = [];
  const warnings: string[] = [];

  for (const sheet of sheets) {
    const rows = sheet.rows.filter(r => r.some(cell => String(cell || '').trim().length > 0));
    if (rows.length === 0) continue;

    // Localiza linha de cabeçalho nas primeiras 15 linhas
    let headerIdx = -1;
    let colMap = {
      aula: -1,
      titulo: -1,
      conteudo: -1,
      objetivos: -1,
      habilidade: -1,
      habilidadePrevia: -1,
      ae: -1,
      tema: -1,
      saresp: -1,
      saeb: -1,
      provaPaulista: -1,
      recursos: -1,
      livro: -1,
    };

    for (let r = 0; r < Math.min(15, rows.length); r++) {
      const normalized = rows[r].map(c => normalizeHeaderKey(c));
      const candidate = {
        aula: normalized.findIndex(h => /\baula\b|n\s*aula|numero/.test(h) && !/objetivo|titulo|conteudo/.test(h)),
        titulo: normalized.findIndex(h => /titulo|nome da aula|assunto/.test(h)),
        conteudo: normalized.findIndex(h => /conteudo|objeto de conhecimento|topico/.test(h)),
        objetivos: normalized.findIndex(h => /objetivo/.test(h)),
        habilidade: normalized.findIndex(
          h => /habilidade/.test(h) && !/previa|recompor|recomposicao/.test(h)
        ),
        habilidadePrevia: normalized.findIndex(h => /habilidade/.test(h) && /previa|recompor|recomposicao/.test(h)),
        ae: normalized.findIndex(h => /aprendizagem essencial|\bae\b/.test(h)),
        tema: normalized.findIndex(h => /\btema\b|unidade tematica/.test(h)),
        saresp: normalized.findIndex(h => /saresp/.test(h)),
        saeb: normalized.findIndex(h => /saeb/.test(h)),
        provaPaulista: normalized.findIndex(h => /prova paulista|farol/.test(h)),
        recursos: normalized.findIndex(h => /recurso|metodologia|estrategia|material/.test(h)),
        livro: normalized.findIndex(h => /livro|caderno|pagina/.test(h)),
      };

      const score = Object.values(candidate).filter(v => v >= 0).length;
      if (score >= 2) {
        headerIdx = r;
        colMap = candidate;
        break;
      }
    }

    if (headerIdx >= 0) {
      for (let r = headerIdx + 1; r < rows.length; r++) {
        const row = rows[r];
        const get = (idx: number) => (idx >= 0 ? String(row[idx] || '').trim() : '');

        const rawAula = get(colMap.aula);
        const titulo = get(colMap.titulo);
        const conteudo = get(colMap.conteudo);
        const objetivos = get(colMap.objetivos);
        const hab = get(colMap.habilidade);
        const habPrev = get(colMap.habilidadePrevia);
        const ae = get(colMap.ae);
        const tema = get(colMap.tema);
        const sarespVal = get(colMap.saresp);
        const saebVal = get(colMap.saeb);
        const ppVal = get(colMap.provaPaulista);
        const recursos = get(colMap.recursos);
        const livro = get(colMap.livro);

        if (tema && tema.length >= 3) temasSet.add(tema);

        if (ae) {
          const aeCodeMatch = ae.match(/\b(AE\s*\d{1,2})\b/i);
          const code = aeCodeMatch ? aeCodeMatch[1].replace(/\s+/g, '').toUpperCase() : `AE${aeMap.size + 1}`;
          const desc = ae.replace(/^AE\s*\d{1,2}\s*[-–—:]?\s*/i, '').trim() || ae;
          if (!aeMap.has(code)) {
            aeMap.set(code, { codigo: code, descricao: desc });
          }
        }

        if (habPrev) {
          const m = habPrev.match(/\b((?:EF|EM)\d{2}[A-Z]{2,4}\d{2}[A-Z]?)\b/);
          const code = m ? m[1].toUpperCase() : `PREV${prevSkillMap.size + 1}`;
          if (!prevSkillMap.has(code)) {
            prevSkillMap.set(code, { codigo: code, descricao: habPrev });
          }
        }

        if (hab) {
          const m = hab.match(/\b((?:EF|EM)\d{2}[A-Z]{2,4}\d{2}[A-Z]?)\b/);
          const code = m ? m[1].toUpperCase() : `HAB${paulistaSkillMap.size + 1}`;
          if (!paulistaSkillMap.has(code)) {
            paulistaSkillMap.set(code, {
              codigo: code,
              descricao: hab,
              focoSaresp: Boolean(sarespVal && !/^(n[aã]o|false|0|-)$/i.test(sarespVal)),
              descritorSaresp: sarespVal && !/^(sim|s|x|true|1|n[aã]o|false|0|-)$/i.test(sarespVal) ? sarespVal : '',
              focoSaeb: saebAllowed && Boolean(saebVal && !/^(n[aã]o|false|0|-)$/i.test(saebVal)),
              descritorSaeb: saebAllowed && saebVal && !/^(sim|s|x|true|1|n[aã]o|false|0|-)$/i.test(saebVal) ? saebVal : '',
              focoProvaPaulista: Boolean(ppVal && !/^(n[aã]o|false|0|-)$/i.test(ppVal)),
              descritorProvaPaulista: ppVal && !/^(sim|s|x|true|1|n[aã]o|false|0|-)$/i.test(ppVal) ? ppVal : '',
            });
          }
        }

        if (rawAula || titulo || conteudo || objetivos) {
          const numMatch = rawAula.match(/\d+/);
          const numero = numMatch
            ? String(Number(numMatch[0])).padStart(2, '0')
            : String(aulas.length + 1).padStart(2, '0');
          const hasSaresp = Boolean(sarespVal && !/^(n[aã]o|false|0|-)$/i.test(sarespVal));
          const hasSaeb = saebAllowed && Boolean(saebVal && !/^(n[aã]o|false|0|-)$/i.test(saebVal));
          const hasPp = Boolean(ppVal && !/^(n[aã]o|false|0|-)$/i.test(ppVal));
          const habCodeMatch = hab.match(/\b((?:EF|EM)\d{2}[A-Z]{2,4}\d{2}[A-Z]?)\b/);

          aulas.push({
            numero,
            titulo: titulo || conteudo.slice(0, 90) || `Aula ${numero}`,
            conteudo: conteudo || titulo,
            objetivos,
            habilidadePaulista: habCodeMatch ? habCodeMatch[1].toUpperCase() : hab,
            cobrancaSaresp: hasSaresp,
            descritorSaresp: hasSaresp && !/^(sim|s|x|true|1)$/i.test(sarespVal) ? sarespVal : '',
            cobrancaSaeb: hasSaeb,
            descritorSaeb: hasSaeb && !/^(sim|s|x|true|1)$/i.test(saebVal) ? saebVal : '',
            cobrancaProvaPaulista: hasPp,
            descritorProvaPaulista: hasPp && !/^(sim|s|x|true|1)$/i.test(ppVal) ? ppVal : '',
            recursosSugeridos: recursos,
            livroEstudanteRef: livro,
          });
        }
      }
    } else {
      // Fallback linha a linha se a planilha não tiver cabeçalho tabular claro
      for (const row of rows) {
        const joined = row.join(' ').trim();
        const habMatch = joined.match(/\b((?:EF|EM)\d{2}[A-Z]{2,4}\d{2}[A-Z]?)\b\s*[-–—:)]?\s*(.*)/);
        if (habMatch && !paulistaSkillMap.has(habMatch[1].toUpperCase())) {
          paulistaSkillMap.set(habMatch[1].toUpperCase(), {
            codigo: habMatch[1].toUpperCase(),
            descricao: habMatch[2]?.trim() || joined,
          });
        }
        const aulaMatch = joined.match(/^Aula\s*(\d{1,2})\s*[-–—:]\s*(.+)/i);
        if (aulaMatch) {
          const numero = String(Number(aulaMatch[1])).padStart(2, '0');
          aulas.push({
            numero,
            titulo: aulaMatch[2].trim(),
            conteudo: aulaMatch[2].trim(),
            objetivos: '',
            habilidadePaulista: habMatch ? habMatch[1].toUpperCase() : '',
            cobrancaSaresp: /\bsaresp\b/i.test(joined),
            descritorSaresp: '',
            cobrancaSaeb: saebAllowed && /\bsaeb\b/i.test(joined),
            descritorSaeb: '',
            cobrancaProvaPaulista: /prova\s+paulista/i.test(joined),
            descritorProvaPaulista: '',
            recursosSugeridos: '',
            livroEstudanteRef: '',
          });
        }
      }
    }
  }

  if (aulas.length === 0) {
    warnings.push(
      'Nenhuma linha de aula estruturada foi identificada automaticamente na planilha. Confira os nomes das colunas (Aula, Título, Conteúdo, Objetivos, Habilidade) ou preencha no rascunho abaixo.'
    );
  }

  return {
    anoLetivo,
    bimestre: resolvedBim,
    anoSerie: resolvedSerie,
    componenteCurricular: resolvedDiscipline,
    aprendizagensEssenciais: Array.from(aeMap.values()),
    habilidadesPrevias: Array.from(prevSkillMap.values()),
    habilidadesCurriculoPaulista: Array.from(paulistaSkillMap.values()),
    temasBimestre: Array.from(temasSet),
    aulas,
    warnings,
    extractionEngine: 'native_pdf_parser',
    matchedPages: sheets.length,
  };
}

/**
 * Fallback 100% local no navegador (PDF.js) para extrair bimestres, feriados,
 * recessos, férias, sábados letivos e eventos de PDFs do Calendário SED
 * quando o endpoint /api/calendar/import-pdf estiver indisponível.
 */
export async function extractSchoolCalendarFromPdfInBrowser(
  file: File,
  targetYear: number
): Promise<{
  year: number;
  bimesters: SchoolBimester[];
  events: SchoolCalendarEvent[];
  warnings: string[];
}> {
  const arrayBuffer = await file.arrayBuffer();
  const pdfDoc = await openPdfDocumentInBrowser(arrayBuffer);
  const totalPages = Number(pdfDoc?.numPages) || 0;
  const pageLines: string[] = [];

  try {
    for (let p = 1; p <= totalPages; p++) {
      const page = await pdfDoc.getPage(p);
      const content = await page.getTextContent();
      const items = Array.isArray(content?.items) ? content.items : [];

      // Agrupa tokens por coordenada Y aproximada para reconstruir linhas visuais do PDF
      const rows: Array<{ y: number; parts: Array<{ x: number; str: string }> }> = [];
      for (const item of items) {
        const str = String((item as any)?.str || '').trim();
        if (!str) continue;
        const transform = Array.isArray((item as any)?.transform) ? (item as any).transform : [];
        const x = Number(transform[4]) || 0;
        const y = Number(transform[5]) || 0;
        const existing = rows.find(r => Math.abs(r.y - y) <= 4);
        if (existing) {
          existing.parts.push({ x, str });
        } else {
          rows.push({ y, parts: [{ x, str }] });
        }
      }

      rows.sort((a, b) => b.y - a.y);
      for (const row of rows) {
        row.parts.sort((a, b) => a.x - b.x);
        const line = row.parts
          .map(pt => pt.str)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (line) pageLines.push(line);
      }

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

  const fullText = pageLines.join('\n');
  const yearMatch = fullText.match(/\b(202[5-9]|203\d)\b/);
  const detectedYear = yearMatch ? Number(yearMatch[1]) : targetYear;

  const toIso = (dd: string, mm: string, yyyy?: string): string | null => {
    const dNum = Number(dd);
    const mNum = Number(mm);
    const yNum = yyyy ? (yyyy.length === 2 ? 2000 + Number(yyyy) : Number(yyyy)) : detectedYear;
    if (!Number.isFinite(dNum) || !Number.isFinite(mNum) || mNum < 1 || mNum > 12 || dNum < 1 || dNum > 31) {
      return null;
    }
    return `${yNum}-${String(mNum).padStart(2, '0')}-${String(dNum).padStart(2, '0')}`;
  };

  const bimestersMap = new Map<SchoolBimester['id'], SchoolBimester>();
  const events: SchoolCalendarEvent[] = [];
  const seenEvents = new Set<string>();

  const classifyLine = (
    text: string
  ): { type: SchoolCalendarEventType; countsAsSchoolDay: boolean } | null => {
    const norm = text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (/(sabado\s+letivo|dia\s+da\s+familia|festa\s+da\s+familia|mostra\s+cultural)/.test(norm)) {
      return { type: 'sabado_letivo', countsAsSchoolDay: true };
    }
    if (/(reposicao|reposicao\s+de\s+aula)/.test(norm)) {
      return { type: 'reposicao', countsAsSchoolDay: true };
    }
    if (/(conselho\s+de\s+classe|conselho\s+de\s+serie|conselho\s+de\s+ano)/.test(norm)) {
      return { type: 'conselho_classe', countsAsSchoolDay: !/nao\s+letivo/.test(norm) };
    }
    if (/(ferias\s+escolares|ferias\s+docentes|ferias\s+discentes|\bferias\b)/.test(norm)) {
      return { type: 'ferias', countsAsSchoolDay: false };
    }
    if (/(recesso|suspensao\s+de\s+aulas|emenda|ponto\s+facultativo)/.test(norm)) {
      return { type: 'recesso', countsAsSchoolDay: false };
    }
    if (
      /(feriado|tiradentes|carnaval|corpus\s+christi|finados|independencia|proclamacao|consciencia\s+negra|sexta[\s-]feira\s+santa|paixao|natal|ano\s+novo|confraternizacao|aparecida|dia\s+do\s+trabalho|revolucao\s+constitucionalista|aniversario\s+d[ao]\s+municipio)/.test(
        norm
      )
    ) {
      return { type: 'feriado', countsAsSchoolDay: false };
    }
    if (/(reuniao|planejamento|replanejamento|formacao\s+pedagogica|acolhimento)/.test(norm)) {
      return {
        type: 'reuniao_pedagogica',
        countsAsSchoolDay: /dia\s+letivo|letivo/.test(norm) && !/nao\s+letivo/.test(norm),
      };
    }
    return null;
  };

  for (const line of pageLines) {
    // 1. Detecta intervalos de Bimestre (ex: "1º Bimestre: 03/02/2026 a 17/04/2026")
    const bimMatch = line.match(
      /\b([1-4])\s*[º°o]?\s*bim(?:estre)?[^\d]{0,25}(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?[^\d]{1,12}(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/i
    );
    if (bimMatch) {
      const bimId = `${bimMatch[1]}B` as SchoolBimester['id'];
      const startDate = toIso(bimMatch[2], bimMatch[3], bimMatch[4]);
      const endDate = toIso(bimMatch[5], bimMatch[6], bimMatch[7]);
      if (startDate && endDate && endDate >= startDate && !bimestersMap.has(bimId)) {
        bimestersMap.set(bimId, {
          id: bimId,
          name: `${bimMatch[1]}º Bimestre`,
          startDate,
          endDate,
        });
      }
      continue;
    }

    // 2. Detecta datas ou intervalos de datas com evento escolar na linha
    const rangeMatch = line.match(
      /(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\s*(?:a|até|-|–)\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/i
    );
    const singleMatch = !rangeMatch ? line.match(/(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/) : null;
    if (!rangeMatch && !singleMatch) continue;

    const classification = classifyLine(line);
    if (!classification) continue;

    const startDate = rangeMatch
      ? toIso(rangeMatch[1], rangeMatch[2], rangeMatch[3])
      : singleMatch
      ? toIso(singleMatch[1], singleMatch[2], singleMatch[3])
      : null;
    const endDate = rangeMatch ? toIso(rangeMatch[4], rangeMatch[5], rangeMatch[6]) : null;
    if (!startDate) continue;

    const cleanTitle = line
      .replace(
        /(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\s*(?:(?:a|até|-|–)\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?)?/gi,
        ' '
      )
      .replace(/^[\s\-–—:|•]+|[\s\-–—:|•]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 110);

    const finalTitle = cleanTitle || 'Evento do Calendário SED';
    const dedupKey = `${startDate}|${endDate || ''}|${finalTitle.toLowerCase()}`;
    if (seenEvents.has(dedupKey)) continue;
    seenEvents.add(dedupKey);

    const eqDay =
      classification.type === 'sabado_letivo' || classification.type === 'reposicao'
        ? detectEquivalentWeekdayFromText(line)
        : null;

    events.push({
      id: `evt-pdf-local-${events.length + 1}-${startDate}`,
      date: startDate,
      ...(endDate && endDate > startDate ? { endDate } : {}),
      title: finalTitle,
      type: classification.type,
      countsAsSchoolDay: classification.countsAsSchoolDay,
      ...(eqDay && eqDay >= 1 && eqDay <= 5 ? { equivalentWeekday: eqDay } : {}),
    });
  }

  events.sort((a, b) => a.date.localeCompare(b.date));
  const bimesters = (['1B', '2B', '3B', '4B'] as const)
    .map(id => bimestersMap.get(id))
    .filter((b): b is SchoolBimester => Boolean(b));

  const warnings: string[] = [
    'Leitura realizada em modo local no navegador (fallback PDF.js). Revise as datas extraídas antes de confirmar.',
  ];
  if (events.length === 0 && bimesters.length === 0) {
    warnings.push(
      'O PDF pode estar em formato de imagem escaneada ou grade visual sem texto selecionável.'
    );
  }

  return {
    year: detectedYear,
    bimesters,
    events,
    warnings,
  };
}
