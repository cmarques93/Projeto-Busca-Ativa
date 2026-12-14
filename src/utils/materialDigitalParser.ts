import JSZip from 'jszip';
import type {
  BimesterId,
  MaterialDigitalConducaoBlock,
  MaterialDigitalLessonData,
  MaterialDigitalVideo,
} from '../types';

export interface MaterialDigitalSlideInput {
  pageNumber: number;
  text: string;
  notes?: string;
}

export interface MaterialDigitalMetadataHints {
  anoSerie?: string;
  bimestre?: BimesterId | string;
  componenteCurricular?: string;
  aulaNumero?: string;
}

export interface ParsedMaterialDigitalMetadata {
  anoSerie: string;
  bimestre: BimesterId | null;
  componenteCurricular: string;
  aulaNumero: string;
  titulo: string;
  etapa?: string;
}

export interface ParsedMaterialDigitalResult {
  metadata: ParsedMaterialDigitalMetadata;
  lessonData: MaterialDigitalLessonData;
  warnings: string[];
}

export interface UnpackedMaterialDigitalFile {
  name: string;
  folderPath: string;
  ext: 'pdf' | 'pptx';
  blob: Blob;
  size: number;
}

const KNOWN_DISCIPLINES: Array<{ label: string; patterns: RegExp[] }> = [
  { label: 'Língua Portuguesa', patterns: [/\bl[ií]ngua\s+portuguesa\b/i, /\bportugu[eê]s\b/i] },
  { label: 'Matemática', patterns: [/\bmatem[aá]tica\b/i] },
  { label: 'História', patterns: [/\bhist[oó]ria\b/i] },
  { label: 'Geografia', patterns: [/\bgeografia\b/i] },
  { label: 'Ciências', patterns: [/\bci[eê]ncias\b/i] },
  { label: 'Língua Inglesa', patterns: [/\bl[ií]ngua\s+inglesa\b/i, /\bingl[eê]s\b/i] },
  { label: 'Arte', patterns: [/\bartes?\b/i] },
  { label: 'Educação Física', patterns: [/\beduca[cç][aã]o\s+f[ií]sica\b/i] },
  { label: 'Biologia', patterns: [/\bbiologia\b/i] },
  { label: 'Física', patterns: [/\bf[ií]sica\b/i] },
  { label: 'Química', patterns: [/\bqu[ií]mica\b/i] },
  { label: 'Filosofia', patterns: [/\bfilosofia\b/i] },
  { label: 'Sociologia', patterns: [/\bsociologia\b/i] },
  { label: 'Projeto de Vida', patterns: [/\bprojeto\s+de\s+vida\b/i] },
  { label: 'Tecnologia e Inovação', patterns: [/\btecnologia\s+e\s+inova[cç][aã]o\b/i, /\btecnologia\b/i] },
  { label: 'Educação Financeira', patterns: [/\beduca[cç][aã]o\s+financeira\b/i] },
  { label: 'Redação e Leitura', patterns: [/\breda[cç][aã]o\s+e\s+leitura\b/i, /\breda[cç][aã]o\b/i] },
];

const ACTIVE_TECHNIQUES: Array<{ label: string; regex: RegExp }> = [
  { label: 'Virem e Conversem', regex: /virem\s+e\s+conversem/i },
  { label: 'Com suas Palavras', regex: /com\s+suas\s+palavras/i },
  { label: 'Todo Mundo Escreve', regex: /todo\s+mundo\s+escreve/i },
  { label: 'Fale como um Especialista', regex: /fale\s+como\s+um\s+especialista/i },
  { label: 'Mostre-me', regex: /\bmostre[\s-]*me\b/i },
  { label: 'Chamada a Frio', regex: /chamada\s+a\s+frio/i },
  { label: 'Escreva-Discuta-Compartilhe', regex: /escreva[\s-]+discuta[\s-]+compartilhe/i },
  { label: 'Pense-Pareie-Compartilhe', regex: /pense[\s-]+pareie[\s-]+compartilhe/i },
  { label: 'Batata Quente', regex: /batata\s+quente/i },
  { label: 'Puxa-Papo', regex: /puxa[\s-]+papo/i },
  { label: 'Sem Saída', regex: /sem\s+sa[ií]da/i },
  { label: 'Bilhete de Saída', regex: /bilhete\s+de\s+sa[ií]da/i },
  { label: 'Leitura Compartilhada', regex: /leitura\s+compartilhada/i },
  { label: 'Roda de Conversa', regex: /roda\s+de\s+conversa/i },
  { label: 'Sala de Aula Invertida', regex: /sala\s+de\s+aula\s+invertida/i },
  { label: 'Tempestade de Ideias', regex: /tempestade\s+de\s+ideias|brainstorming/i },
];

const NOISE_LINE_RX =
  /^(?:©\s*Getty\s*Images.*|Reprodu[cç][aã]o\s*[–-].*|Fonte:\s*.*|Dispon[ií]vel\s+em:.*|Acesso\s+em:.*|MATERIAL\s+DIGITAL|SEDUC[\s-]*SP|S[aã]o\s+Paulo|Governo\s+do\s+Estado|Slide\s+\d+|Para\s+professores|Clique\s+aqui.*|Imagem\s+ilustrativa.*|\d{1,3})$/i;

function clip(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

function cleanLines(text: string): string[] {
  return String(text || '')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(l => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function normalizeAnoSerieMd(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const ano = s.match(/\b([1-9])\s*[º°o]?\s*ano\b/i);
  if (ano) return `${ano[1]}º Ano`;
  const serie = s.match(/\b([1-3])\s*[ªº°a]?\s*s[eé]rie(?:\s*(?:do\s*)?(?:em|ensino\s*m[eé]dio))?\b/i);
  if (serie) return `${serie[1]}ª Série EM`;
  const emShort = s.match(/\b([1-3])\s*[ªº°]?\s*em\b/i);
  if (emShort) return `${emShort[1]}ª Série EM`;
  return '';
}

function normalizeBimesterMd(raw?: string | null): BimesterId | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const upper = s.toUpperCase();
  if (upper === '1B' || upper === '2B' || upper === '3B' || upper === '4B') {
    return upper as BimesterId;
  }
  const m = s.match(
    /\b([1-4])\s*[º°o]?\s*bim(?:estre|\.)?|\bbimestre\s*([1-4])\b|(?:^|\s)[º°o]\s*\n?\s*([1-4])\s*bim|\b([1-4])b\b/i
  );
  const d = m?.[1] || m?.[2] || m?.[3] || m?.[4];
  return d ? (`${d}B` as BimesterId) : null;
}

function detectDisciplineMd(text: string): string {
  for (const item of KNOWN_DISCIPLINES) {
    if (item.patterns.some(rx => rx.test(text))) {
      return item.label;
    }
  }
  return '';
}

function normalizeLessonNumber(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const digits = s.match(/\d+/)?.[0];
  if (!digits) return '';
  const n = Number(digits);
  if (!Number.isFinite(n) || n <= 0 || n > 99) return '';
  return String(n).padStart(2, '0');
}

function extractLessonNumberFromText(text: string): string {
  const patterns = [
    /\baula\s*(?:n[º°.]?\s*)?(\d{1,2})\b/i,
    /\bA(\d{1,2})(?:[_\s.-]|$)/,
    /\b(\d{1,2})\s*[-–]\s*[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/,
  ];
  for (const rx of patterns) {
    const m = text.match(rx);
    if (m?.[1]) {
      const norm = normalizeLessonNumber(m[1]);
      if (norm) return norm;
    }
  }
  return '';
}

function detectCoverTitle(slide1Lines: string[], discipline: string): string {
  const skipRx =
    /^(?:material\s+digital|ensino\s+(?:m[eé]dio|fundamental)|[1-9]\s*[º°]?\s*ano|[1-3]\s*[ªº°]?\s*s[eé]rie|[1-4]\s*[º°]?\s*bimestre|aula\s*\d+|s[aã]o\s+paulo|seduc|governo\s+do\s+estado|secretaria\s+da\s+educa[cç][aã]o|vers[aã]o\s+\d+|reprodu[cç][aã]o|©.*|\d{4})$/i;

  const candidates = slide1Lines.filter(line => {
    if (line.length < 4 || line.length > 140) return false;
    if (skipRx.test(line)) return false;
    if (discipline && line.toLowerCase() === discipline.toLowerCase()) return false;
    if (/^[1-4]\s*[º°]?\s*bimestre\s*[–-]\s*aula\s*\d+/i.test(line)) return false;
    if (/^aula\s*\d+\s*[–-]?\s*$/i.test(line)) return false;
    if (/^dispon[ií]vel\s+em:/i.test(line)) return false;
    if (/^fonte:/i.test(line)) return false;
    return true;
  });

  if (candidates.length === 0) return '';
  // Usually the main cover title is the first or longest clean candidate on slide 1
  if (candidates.length >= 2 && candidates[0].length < 45 && candidates[1].length < 65 && !/[.!?]$/.test(candidates[0])) {
    // Handle multi-line wrapped cover title
    const secondLooksLikeMeta =
      /\b(?:bimestre|ensino|ano|s[eé]rie|aula\s+\d+|material\s+digital)\b/i.test(candidates[1]);
    if (!secondLooksLikeMeta && !KNOWN_DISCIPLINES.some(d => d.patterns.some(p => p.test(candidates[1])))) {
      return clip(`${candidates[0]} ${candidates[1]}`, 140);
    }
  }
  return clip(candidates[0], 140);
}

function extractBulletsFromBlock(text: string): string[] {
  const lines = cleanLines(text);
  const items: string[] = [];
  let current = '';

  for (const line of lines) {
    if (/^(?:conte[uú]dos?|objetivos?|aula\s*\d+|material\s+digital|\d+\s*minutos?)$/i.test(line)) continue;
    if (NOISE_LINE_RX.test(line)) continue;
    const isBullet = /^[•●▪▸►–—-]\s+/.test(line);
    const cleaned = line.replace(/^[•●▪▸►–—-]\s+/, '').trim();
    if (!cleaned) continue;

    if (isBullet) {
      if (current) items.push(current.trim());
      current = cleaned;
    } else if (!current) {
      current = cleaned;
    } else if (/[.;!?]$/.test(current) && /^[A-ZÁÉÍÓÚÂÊÔÃÕÇ]/.test(cleaned)) {
      items.push(current.trim());
      current = cleaned;
    } else {
      current += ` ${cleaned}`;
    }
  }
  if (current) items.push(current.trim());

  return items
    .map(i => clip(i, 220))
    .filter((v, idx, arr) => v.length >= 4 && arr.indexOf(v) === idx)
    .slice(0, 8);
}

function extractTechniques(text: string): string[] {
  const found: string[] = [];
  for (const t of ACTIVE_TECHNIQUES) {
    if (t.regex.test(text)) found.push(t.label);
  }
  return found;
}

function stripTimeAndTechniqueBadges(lines: string[]): string[] {
  return lines.filter(l => {
    if (/^\d+\s*minutos?$/i.test(l)) return false;
    if (NOISE_LINE_RX.test(l)) return false;
    if (ACTIVE_TECHNIQUES.some(t => new RegExp(`^${t.regex.source}$`, 'i').test(l))) return false;
    return true;
  });
}

function extractBookReferences(fullText: string): string[] {
  const refs = new Set<string>();
  const patterns = [
    /Livro\s+do\s+Estudante[^.\n;]{0,90}/gi,
    /Caderno\s+do\s+Aluno[^.\n;]{0,80}/gi,
    /Curr[ií]culo\s+em\s+A[cç][aã]o[^.\n;]{0,80}/gi,
  ];
  for (const rx of patterns) {
    let m: RegExpExecArray | null;
    while ((m = rx.exec(fullText)) !== null) {
      const cleaned = clip(m[0].replace(/\s+/g, ' ').trim(), 120);
      if (cleaned.length >= 12) refs.add(cleaned);
    }
  }
  return Array.from(refs).slice(0, 5);
}

function stripInlineBadges(raw: string): string {
  let out = raw;
  for (const t of ACTIVE_TECHNIQUES) {
    out = out.replace(new RegExp(`\\b${t.regex.source}\\b`, 'gi'), ' ');
  }
  return out
    .replace(/\b\d+\s*minutos?\b/gi, ' ')
    .replace(/\b(?:Pause e responda|Na pr[aá]tica|Encerramento|Foco no conte[uú]do|Link para v[ií]deo)\b/gi, ' ')
    .replace(/Produzido\s+pela\s+SEDUC[\s-]*SP/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractVideoFromSlide(text: string): MaterialDigitalVideo | null {
  const urlMatch = text.match(/https?:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=[\w-]+|youtu\.be\/[\w-]+|vimeo\.com\/\d+|[^\s)"']+)/i);
  const flatText = text.replace(/\s+/g, ' ').trim();

  // Padrão ABNT dos slides SEDUC-SP: "AUTOR. Título do vídeo. Disponível em: https://..."
  let abntTitle = '';
  const dispMatch = flatText.match(/([^\n•●]{8,220}?)\.\s*Dispon[ií]vel\s+em:\s*https?:\/\//i);
  if (dispMatch?.[1]) {
    const rawRef = dispMatch[1]
      .replace(/^.*?(?:“[^”]+”\.|["][^"]+["]\.)\s*/i, '')
      .replace(/^.*?[?!]\s+/, '')
      .trim();
    if (rawRef.length >= 8 && rawRef.length <= 160) {
      abntTitle = rawRef;
    }
  }

  const lines = stripTimeAndTechniqueBadges(cleanLines(text)).filter(
    l =>
      !/^(?:link\s+para\s+v[ií]deo|foco\s+no\s+conte[uú]do|para\s+come[cç]ar|assista\s+ao\s+v[ií]deo)$/i.test(l) &&
      !/^dispon[ií]vel\s+em:/i.test(l) &&
      !/^https?:\/\//i.test(l) &&
      !/^acesso\s+em:/i.test(l)
  );

  const titleCandidate =
    abntTitle ||
    lines.find(l => l.length >= 10 && l.length <= 130 && !/^(?:assista|observe|enquanto|ao\s+assistir|preste\s+aten)/i.test(l)) ||
    lines[0] ||
    '';

  const orientMatch = flatText.match(/(Assista\s+ao\s+v[ií]deo[^.]{8,190}(?:\.|[:?]))/i);
  const orientacao =
    orientMatch?.[1] ||
    lines.find(
      l =>
        l !== titleCandidate &&
        l.length >= 18 &&
        !l.includes('http') &&
        /(?:assista|observe|anote|identifique|responda|reflita|aten[cç][aã]o|pergunta|\?)/i.test(l)
    );

  if (!urlMatch && !titleCandidate) return null;
  return {
    titulo: clip(titleCandidate || 'Vídeo recomendado no Material Digital', 140),
    url: urlMatch ? urlMatch[0].replace(/[.,;)]+$/, '') : undefined,
    orientacao: orientacao ? clip(orientacao, 180) : undefined,
  };
}

/**
 * Parser determinístico (100% local, sem IA) calibrado na estrutura oficial dos
 * slides do Material Digital da SEDUC-SP (PDF e PPTX).
 */
export function parseMaterialDigitalFromSlides(
  slides: MaterialDigitalSlideInput[],
  fileName: string,
  folderPath = '',
  hints: MaterialDigitalMetadataHints = {}
): ParsedMaterialDigitalResult {
  const warnings: string[] = [];
  const totalSlides = slides.length;
  const slide1Text = slides[0]?.text || '';
  const slide1Lines = cleanLines(slide1Text);
  const pathAndFile = `${folderPath} / ${fileName}`;
  const firstTwoSlides = slides
    .slice(0, 2)
    .map(s => s.text)
    .join('\n');
  const fullText = slides.map(s => `${s.text}\n${s.notes || ''}`).join('\n');

  // 1. Metadata detection (Slide 1 priority -> folder/filename -> hints)
  const anoSerie =
    normalizeAnoSerieMd(slide1Text) ||
    normalizeAnoSerieMd(pathAndFile) ||
    normalizeAnoSerieMd(hints.anoSerie) ||
    '';

  const bimestre =
    normalizeBimesterMd(slide1Text) ||
    normalizeBimesterMd(pathAndFile) ||
    normalizeBimesterMd(hints.bimestre) ||
    null;

  const componenteCurricular =
    detectDisciplineMd(slide1Text) ||
    detectDisciplineMd(pathAndFile) ||
    (hints.componenteCurricular || '').trim() ||
    detectDisciplineMd(firstTwoSlides) ||
    '';

  const aulaNumero =
    extractLessonNumberFromText(slide1Text) ||
    extractLessonNumberFromText(fileName) ||
    extractLessonNumberFromText(folderPath) ||
    normalizeLessonNumber(hints.aulaNumero) ||
    '';

  const etapa = /\bensino\s+m[eé]dio\b/i.test(slide1Text)
    ? 'Ensino Médio'
    : /\bensino\s+fundamental\b/i.test(slide1Text)
      ? 'Ensino Fundamental'
      : anoSerie.includes('Série')
        ? 'Ensino Médio'
        : anoSerie.includes('Ano')
          ? 'Ensino Fundamental'
          : undefined;

  const tituloSlide =
    detectCoverTitle(slide1Lines, componenteCurricular) ||
    clip(
      fileName
        .replace(/\.(pdf|pptx)$/i, '')
        .replace(/[_-]+/g, ' ')
        .replace(/^\d+\s*/, '')
        .trim(),
      120
    );

  // 2. Slide-by-slide pedagogical classification
  let conteudosSlide: string[] = [];
  let objetivosSlide: string[] = [];
  const paraComecarParts: string[] = [];
  const focoConteudoResumo: string[] = [];
  const videos: MaterialDigitalVideo[] = [];
  const pauseResponda: string[] = [];
  const naPraticaParts: string[] = [];
  const encerramentoParts: string[] = [];
  const resumoParts: string[] = [];
  const referencias: string[] = [];
  const conducaoProfessor: MaterialDigitalConducaoBlock[] = [];
  const tecnicasSet = new Set<string>();
  let habilidade = '';
  let trilhaExercicios = '';

  const seenVideoUrls = new Set<string>();
  const seenVideoTitles = new Set<string>();
  const seenPauseKeys = new Set<string>();
  let inTeacherSection = false;

  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i];
    const text = slide.text || '';
    const notes = slide.notes || '';
    const lines = cleanLines(text);
    const headerSlice = lines.slice(0, 4).join(' ');
    const normHeader = headerSlice
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

    // Detect active teaching techniques across both slide text and speaker notes
    for (const tech of extractTechniques(`${text}\n${notes}`)) {
      tecnicasSet.add(tech);
    }

    // Check PPTX speaker notes for teacher guidance ("Dinâmica de condução", "Habilidade", "Tempo")
    if (notes.trim().length > 15) {
      if (!habilidade) {
        const habNotes = notes.match(/Habilidade\s*:?\s*([^\n]{10,280})/i);
        if (habNotes?.[1]) habilidade = clip(habNotes[1], 260);
      }
      const tempoNote = notes.match(/Tempo\s*:?\s*(\d+\s*minutos?)/i)?.[1];
      const dinNote = notes.match(/Din[aâ]mica\s+de\s+condu[cç][aã]o\s*:?\s*([\s\S]{15,500})/i)?.[1];
      const cleanedNote = clip((dinNote || notes).replace(/Habilidade\s*:?[^\n]+/i, '').trim(), 340);
      if (cleanedNote.length >= 20) {
        conducaoProfessor.push({
          slides: `Slide ${slide.pageNumber}`,
          tempo: tempoNote,
          dinamica: cleanedNote,
        });
      }
    }

    if (i === 0) continue; // Cover slide already parsed

    // Slide separador "Para professores" abre a seção docente até o final do arquivo
    if (/^para\s+professores$/i.test(text.trim())) {
      inTeacherSection = true;
      continue;
    }

    // A) "Para professores" slides (PDFs place all teacher scripts in the final slides!)
    const isTeacherSlide =
      inTeacherSection ||
      /\bpara\s+professores\b/i.test(headerSlice) ||
      /\bdin[aâ]mica\s+de\s+condu[cç][aã]o\s*:/i.test(text) ||
      /\btrilha\s+de\s+exerc[ií]cios\b/i.test(text);

    if (isTeacherSlide) {
      // Habilidade (often on "Para professores · Slide 2")
      const habMatch = text.match(/Habilidade\s*:?\s*([\s\S]{10,360}?)(?=\n(?:Slide\s+\d|Tempo:|Din[aâ]mica|Aprofundamento|Para\s+professores)|$)/i);
      if (habMatch?.[1] && (!habilidade || habMatch[1].length > habilidade.length)) {
        habilidade = clip(habMatch[1], 320);
      }

      // Trilha de exercícios
      if (/\btrilha\s+de\s+exerc[ií]cios\b/i.test(text)) {
        const trilhaLines = stripTimeAndTechniqueBadges(lines).filter(
          l => !/^(?:para\s+professores|trilha\s+de\s+exerc[ií]cios|slide\s*\d+)$/i.test(l)
        );
        if (trilhaLines.length > 0) {
          trilhaExercicios = clip(trilhaLines.join(' '), 280);
        }
      }

      // Slide reference + Tempo + Dinâmica de condução
      const slideRef =
        text.match(/\b(Slides?\s+\d+(?:\s*(?:a|e|-|–)\s*\d+)?)\b/i)?.[1] || `Slide ${slide.pageNumber}`;
      const tempo = text.match(/Tempo\s*:?\s*([^\n.]{3,35})/i)?.[1]?.trim();
      const dinMatch = text.match(/Din[aâ]mica\s+de\s+condu[cç][aã]o\s*:?\s*([\s\S]{15,520})/i);
      if (dinMatch?.[1]) {
        const dinamicaClean = clip(
          dinMatch[1]
            .replace(/Expectativa\s+de\s+respostas?\s*:[\s\S]*/i, '')
            .replace(/Para\s+professores/gi, '')
            .trim(),
          360
        );
        if (dinamicaClean.length >= 15) {
          conducaoProfessor.push({
            slides: slideRef,
            tempo,
            dinamica: dinamicaClean,
          });
        }
      }
      continue;
    }

    // B) Conteúdos / Objetivos (usually Slide 2)
    if (
      (normHeader.includes('conteudo') && normHeader.includes('objetivo')) ||
      (i <= 2 && /\bconte[uú]dos?\b/i.test(text) && /\bobjetivos?\b/i.test(text))
    ) {
      const objIdx = text.search(/\bobjetivos?\b/i);
      const contIdx = text.search(/\bconte[uú]dos?\b/i);
      if (contIdx >= 0 && objIdx > contIdx) {
        conteudosSlide = extractBulletsFromBlock(text.slice(contIdx, objIdx));
        objetivosSlide = extractBulletsFromBlock(text.slice(objIdx));
      } else if (objIdx >= 0 && contIdx > objIdx) {
        objetivosSlide = extractBulletsFromBlock(text.slice(objIdx, contIdx));
        conteudosSlide = extractBulletsFromBlock(text.slice(contIdx));
      } else {
        const all = extractBulletsFromBlock(text);
        conteudosSlide = all.slice(0, Math.ceil(all.length / 2));
        objetivosSlide = all.slice(Math.ceil(all.length / 2));
      }
      continue;
    }

    // C) Referências
    if (/\brefer[eê]ncias\b/i.test(normHeader)) {
      const refLines = lines.filter(
        l => !/^(?:refer[eê]ncias|para\s+professores|identidade\s+visual.*)$/i.test(l) && l.length >= 18
      );
      for (const r of refLines) {
        if (referencias.length < 6) {
          referencias.push(clip(r, 170));
        }
      }
      continue;
    }

    // D) Link para vídeo (or any slide containing a YouTube / Vimeo link)
    if (
      normHeader.includes('link para video') ||
      /https?:\/\/(?:www\.)?(?:youtube\.com\/watch|youtu\.be\/|vimeo\.com\/)/i.test(text)
    ) {
      const vid = extractVideoFromSlide(text);
      if (vid) {
        const urlKey = (vid.url || '').toLowerCase();
        const titleKey = vid.titulo.toLowerCase().slice(0, 40);
        if ((urlKey && !seenVideoUrls.has(urlKey)) || (!urlKey && !seenVideoTitles.has(titleKey))) {
          if (urlKey) seenVideoUrls.add(urlKey);
          seenVideoTitles.add(titleKey);
          videos.push(vid);
        }
      }
      if (normHeader.includes('link para video')) continue;
    }

    // E) Para começar
    if (normHeader.includes('para comecar')) {
      const bodyLines = stripTimeAndTechniqueBadges(lines).filter(
        l => !/^para\s+come[cç]ar$/i.test(l)
      );
      if (bodyLines.length > 0) {
        paraComecarParts.push(stripInlineBadges(bodyLines.join(' ')));
      }
      continue;
    }

    // F) Pause e responda (skip duplicate correction slide by normalized fingerprint)
    if (normHeader.includes('pause e responda')) {
      if (normHeader.includes('correcao') && pauseResponda.length > 0) continue;
      const bodyLines = stripTimeAndTechniqueBadges(lines).filter(
        l => !/^pause\s+e\s+responda(?:\s+corre[cç][aã]o)?$/i.test(l)
      );
      const cleaned = clip(stripInlineBadges(bodyLines.join(' ')), 230);
      const fp = cleaned.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 42);
      if (cleaned.length >= 18 && fp && !seenPauseKeys.has(fp) && pauseResponda.length < 4) {
        seenPauseKeys.add(fp);
        pauseResponda.push(cleaned);
      }
      continue;
    }

    // G) Na prática (capture statement; avoid replacing with long correction)
    if (normHeader.includes('na pratica')) {
      const isCorrection = normHeader.includes('correcao') || normHeader.includes('resolucao');
      if (isCorrection && naPraticaParts.length > 0) continue;
      const bodyLines = stripTimeAndTechniqueBadges(lines).filter(
        l => !/^na\s+pr[aá]tica(?:\s+corre[cç][aã]o)?$/i.test(l)
      );
      if (bodyLines.length > 0) {
        const cleaned = stripInlineBadges(bodyLines.join(' '));
        if (cleaned) naPraticaParts.push(cleaned);
      }
      continue;
    }

    // H) Encerramento
    if (normHeader.includes('encerramento')) {
      const bodyLines = stripTimeAndTechniqueBadges(lines).filter(
        l => !/^encerramento$/i.test(l)
      );
      if (bodyLines.length > 0) {
        const cleaned = stripInlineBadges(bodyLines.join(' '));
        if (cleaned) encerramentoParts.push(cleaned);
      }
      continue;
    }

    // I) Resumo
    if (normHeader.includes('resumo') || normHeader.includes('o que aprendemos')) {
      const bodyLines = stripTimeAndTechniqueBadges(lines).filter(
        l => !/^(?:resumo|o\s+que\s+aprendemos\??)$/i.test(l)
      );
      if (bodyLines.length > 0) {
        resumoParts.push(stripInlineBadges(bodyLines.join(' ')));
      }
      continue;
    }

    // J) Foco no conteúdo / Para refletir / Conceitos principais
    if (
      normHeader.includes('foco no conteudo') ||
      normHeader.includes('para refletir') ||
      normHeader.includes('saiba mais') ||
      normHeader.includes('aprofundando')
    ) {
      const bodyLines = stripTimeAndTechniqueBadges(lines).filter(
        l => !/^(?:foco\s+no\s+conte[uú]do|para\s+refletir|saiba\s+mais|aprofundando)$/i.test(l)
      );
      if (bodyLines.length > 0 && focoConteudoResumo.length < 6) {
        const cleanedText = stripInlineBadges(bodyLines.slice(0, 3).join(' — '));
        const snippet = clip(cleanedText, 190);
        if (snippet.length >= 22 && !focoConteudoResumo.some(f => f.slice(0, 35) === snippet.slice(0, 35))) {
          focoConteudoResumo.push(snippet);
        }
      }
    }
  }

  // Fallback skill code detection anywhere in text if not in "Para professores"
  if (!habilidade) {
    const codeMatch = fullText.match(/\b((?:EF\d{2}[A-Z]{2}\d+[A-Z]?|EM13[A-Z]{2,4}\d+[A-Z]?))\b/);
    if (codeMatch?.[1]) {
      habilidade = codeMatch[1];
    }
  }

  const livroReferencias = extractBookReferences(fullText);

  if (!anoSerie) warnings.push('Ano/Série não identificado automaticamente no slide de capa ou pasta.');
  if (!componenteCurricular) warnings.push('Componente curricular não identificado automaticamente.');
  if (!bimestre) warnings.push('Bimestre não identificado automaticamente.');
  if (!aulaNumero) warnings.push('Número da aula não identificado automaticamente.');

  const lessonData: MaterialDigitalLessonData = {
    arquivoOrigem: folderPath ? `${folderPath}/${fileName}` : fileName,
    atualizadoEm: new Date().toISOString(),
    totalSlides,
    tituloSlide: tituloSlide || undefined,
    habilidade: habilidade || undefined,
    conteudosSlide,
    objetivosSlide,
    paraComecar: paraComecarParts.length > 0 ? clip(paraComecarParts.join(' '), 340) : undefined,
    tecnicasAtivas: Array.from(tecnicasSet).slice(0, 8),
    focoConteudoResumo,
    videos: videos.slice(0, 6),
    pauseResponda: pauseResponda.slice(0, 4),
    naPratica: naPraticaParts.length > 0 ? clip(naPraticaParts.join(' '), 380) : undefined,
    encerramento: encerramentoParts.length > 0 ? clip(encerramentoParts.join(' '), 280) : undefined,
    resumo: resumoParts.length > 0 ? clip(resumoParts.join(' '), 320) : undefined,
    trilhaExercicios: trilhaExercicios || undefined,
    livroReferencias,
    referencias: referencias.slice(0, 5),
    conducaoProfessor: conducaoProfessor.slice(0, 8),
  };

  return {
    metadata: {
      anoSerie,
      bimestre,
      componenteCurricular,
      aulaNumero,
      titulo: tituloSlide,
      etapa,
    },
    lessonData,
    warnings,
  };
}

/**
 * Extrai texto estruturado de um XML de slide/notas do PowerPoint (.pptx).
 * Funciona tanto no navegador (DOMParser) quanto em ambiente Node (regex fallback).
 */
function extractTextFromPptxXml(xml: string): string {
  if (!xml) return '';
  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(xml, 'application/xml');
      const paragraphs = Array.from(doc.getElementsByTagNameNS('*', 'p'));
      if (paragraphs.length > 0) {
        const lines: string[] = [];
        for (const p of paragraphs) {
          const texts = Array.from(p.getElementsByTagNameNS('*', 't'))
            .map(node => node.textContent || '')
            .join('');
          const cleaned = texts.replace(/\s+/g, ' ').trim();
          if (cleaned) lines.push(cleaned);
        }
        return lines.join('\n');
      }
    } catch {
      // Fallback para regex abaixo
    }
  }

  // Fallback universal para ambientes sem DOMParser
  const paragraphs = xml.split(/<\/a:p>/i);
  const lines: string[] = [];
  for (const para of paragraphs) {
    const matches = para.match(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/gi);
    if (!matches) continue;
    const line = matches
      .map(m =>
        m
          .replace(/<[^>]+>/g, '')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
      )
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (line) lines.push(line);
  }
  return lines.join('\n');
}

function yieldBrowserFrame(): Promise<void> {
  return new Promise(resolve => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => window.setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * Extrai todos os slides + anotações do apresentador (speaker notes) de um arquivo .pptx
 * 100% no navegador via JSZip em pequenos lotes assíncronos (sem travar a aba).
 */
export async function extractPptxSlidesInBrowser(
  fileOrBlob: Blob | ArrayBuffer,
  onSlideProgress?: (currentSlide: number, totalSlides: number) => void
): Promise<MaterialDigitalSlideInput[]> {
  const zip = await JSZip.loadAsync(fileOrBlob);
  const slideEntries: Array<{ num: number; path: string }> = [];

  zip.forEach((relativePath, entry) => {
    if (entry.dir) return;
    const m = relativePath.match(/^ppt\/slides\/slide(\d+)\.xml$/i);
    if (m) {
      slideEntries.push({ num: Number(m[1]), path: relativePath });
    }
  });

  slideEntries.sort((a, b) => a.num - b.num);

  const slides: MaterialDigitalSlideInput[] = [];
  const totalSlides = slideEntries.length;

  for (let idx = 0; idx < totalSlides; idx++) {
    const sEntry = slideEntries[idx];
    const slideXml = await zip.file(sEntry.path)?.async('string');
    const text = extractTextFromPptxXml(slideXml || '');

    // Tenta descobrir o notesSlide exato via relationship XML do slide; fallback para notesSlide{num}.xml
    let notesPath = `ppt/notesSlides/notesSlide${sEntry.num}.xml`;
    const relsPath = `ppt/slides/_rels/slide${sEntry.num}.xml.rels`;
    const relsXml = await zip.file(relsPath)?.async('string');
    if (relsXml) {
      const targetMatch = relsXml.match(/Target="[^"]*?(notesSlides\/notesSlide\d+\.xml)"/i);
      if (targetMatch?.[1]) {
        notesPath = `ppt/${targetMatch[1]}`;
      }
    }

    const notesXml = await zip.file(notesPath)?.async('string');
    const notes = notesXml ? extractTextFromPptxXml(notesXml) : '';

    slides.push({
      pageNumber: sEntry.num,
      text,
      notes: notes || undefined,
    });

    // Reporta progresso e cede controle ao navegador a cada 2 slides para manter a UI fluida
    if (idx === 0 || idx === totalSlides - 1 || (idx + 1) % 2 === 0) {
      onSlideProgress?.(idx + 1, totalSlides);
      await yieldBrowserFrame();
    }
  }

  return slides;
}

export interface UnpackProgressEvent {
  current: number;
  total: number;
  fileName: string;
}

/**
 * Recebe arquivos selecionados pelo Master (.zip, .pptx, .pdf) e expande automaticamente
 * pastas compactadas (.zip) em lotes assíncronos (cedendo controle ao navegador a cada arquivo),
 * preservando o caminho das subpastas como dica de série/bimestre/disciplina.
 */
export async function unpackMaterialDigitalFiles(
  fileList: FileList | File[],
  onProgress?: (evt: UnpackProgressEvent) => void,
  shouldCancel?: () => boolean
): Promise<{
  files: UnpackedMaterialDigitalFile[];
  skippedCount: number;
  cancelled: boolean;
}> {
  const inputFiles = Array.from(fileList || []);
  const results: UnpackedMaterialDigitalFile[] = [];
  let skippedCount = 0;
  let cancelled = false;

  // Fase 1: abre os .zip e contabiliza o total exato de entradas válidas para barra de progresso real
  const workQueue: Array<
    | {
        kind: 'zip_entry';
        zipRootName: string;
        path: string;
        ext: 'pdf' | 'pptx';
        entry: JSZip.JSZipObject;
      }
    | {
        kind: 'direct_file';
        file: File;
        ext: 'pdf' | 'pptx';
      }
  > = [];

  for (const file of inputFiles) {
    if (shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.zip')) {
      onProgress?.({ current: 0, total: Math.max(1, inputFiles.length), fileName: `Abrindo ${file.name}...` });
      await yieldBrowserFrame();
      const zip = await JSZip.loadAsync(file);
      const zipRootName = file.name.replace(/\.zip$/i, '');
      const entries: Array<{ path: string; entry: JSZip.JSZipObject }> = [];
      zip.forEach((relPath, entry) => {
        entries.push({ path: relPath, entry });
      });
      entries.sort((a, b) => a.path.localeCompare(b.path, 'pt-BR', { numeric: true }));

      for (const { path, entry } of entries) {
        if (entry.dir) continue;
        if (
          path.startsWith('__MACOSX/') ||
          path.includes('/__MACOSX/') ||
          /(?:^|\/)\.[^/]+$/.test(path) ||
          /(?:^|\/)~\$[^/]+$/.test(path)
        ) {
          continue;
        }
        const extMatch = path.match(/\.(pdf|pptx)$/i);
        if (!extMatch) {
          skippedCount++;
          continue;
        }
        workQueue.push({
          kind: 'zip_entry',
          zipRootName,
          path,
          ext: extMatch[1].toLowerCase() as 'pdf' | 'pptx',
          entry,
        });
      }
    } else if (lower.endsWith('.pdf') || lower.endsWith('.pptx')) {
      workQueue.push({
        kind: 'direct_file',
        file,
        ext: lower.endsWith('.pdf') ? 'pdf' : 'pptx',
      });
    } else {
      skippedCount++;
    }
  }

  // Fase 2: descompacta cada item cedendo controle ao navegador a cada arquivo
  const totalItems = workQueue.length;
  for (let i = 0; i < totalItems; i++) {
    if (shouldCancel?.()) {
      cancelled = true;
      break;
    }
    const item = workQueue[i];
    if (item.kind === 'zip_entry') {
      const parts = item.path.split('/');
      const baseName = parts.pop() || item.path;
      const innerFolder = parts.join('/');
      const folderPath = innerFolder ? `${item.zipRootName}/${innerFolder}` : item.zipRootName;

      onProgress?.({
        current: i + 1,
        total: totalItems,
        fileName: baseName,
      });

      const blob = await item.entry.async('blob');
      if (blob.size > 0) {
        results.push({
          name: baseName,
          folderPath,
          ext: item.ext,
          blob,
          size: blob.size,
        });
      }
    } else {
      const rel = (item.file as any).webkitRelativePath as string | undefined;
      const folderPath = rel && rel.includes('/') ? rel.split('/').slice(0, -1).join('/') : '';
      onProgress?.({
        current: i + 1,
        total: totalItems,
        fileName: item.file.name,
      });
      results.push({
        name: item.file.name,
        folderPath,
        ext: item.ext,
        blob: item.file,
        size: item.file.size,
      });
    }

    // Cede controle ao navegador a cada arquivo extraído do ZIP
    await yieldBrowserFrame();
  }

  return { files: results, skippedCount, cancelled };
}
