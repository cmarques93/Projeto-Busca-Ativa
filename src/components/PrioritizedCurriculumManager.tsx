import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileSpreadsheet,
  FileText,
  Filter,
  Layers,
  Loader2,
  Pencil,
  Plus,
  Save,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  BimesterId,
  CurriculumSkillItem,
  PrioritizedCurriculumEntry,
  PrioritizedCurriculumLesson,
  UserSession,
} from '../types';
import { planningFirestoreService } from '../lib/planningFirestoreService';
import { registrarAuditoria } from '../lib/auditService';
import { BIMESTER_LABELS, formatIsoDateBr, isSaebApplicableDiscipline } from '../utils/planningUtils';
import {
  ALL_BIMESTERS,
  AsyncImportProgress,
  buildCurriculumDryRunSummary,
  buildProgressSnapshot,
  yieldToMainThread,
} from '../utils/importBatchUtils';
import {
  extractSeducSliceNatively,
  type IndexedCurriculumPdf,
} from '../utils/curriculumPdfCore';
import {
  extractGenericTextPdfLocally,
  indexCurriculumPdfInBrowser,
  parseCsvTextToRows,
  parseCurriculumSpreadsheetInBrowser,
} from '../utils/browserPdfEngine';
import { InfoTooltip } from './InfoTooltip';
import {
  MaterialDigitalBatchUploader,
  MaterialDigitalTargetHint,
} from './MaterialDigitalBatchUploader';

interface PrioritizedCurriculumManagerProps {
  schoolId: string;
  currentUser: UserSession;
  curricula: PrioritizedCurriculumEntry[];
  activeYear: number;
  knownSeries?: string[];
  knownDisciplines?: string[];
}

interface InspectedPdfSlice {
  key: string;
  anoSerie: string;
  bimestre: BimesterId;
  pageCount: number;
  aePages: number;
  escopoPages: number;
  provaPaulistaPages?: number;
  matrizPages: number;
  sarespSaebPages?: number;
  estimatedChars: number;
}

interface InspectedPdfSession {
  pdfToken: string;
  fileName: string;
  totalPages: number;
  isScanned: boolean;
  componenteCurricular: string;
  anoLetivo: number;
  etapa: string;
  parseDurationMs: number;
  slices: InspectedPdfSlice[];
  indexedPdf: IndexedCurriculumPdf;
}

const DEFAULT_SERIES = [
  '6º Ano',
  '7º Ano',
  '8º Ano',
  '9º Ano',
  '1ª Série EM',
  '2ª Série EM',
  '3ª Série EM',
];

const DEFAULT_DISCIPLINES = [
  'Língua Portuguesa',
  'Matemática',
  'História',
  'Geografia',
  'Ciências',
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

function createEmptyCurriculum(schoolId: string, year: number, author: string): PrioritizedCurriculumEntry {
  const now = new Date().toISOString();
  return {
    id: `curr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    schoolId,
    anoLetivo: year,
    bimestre: '1B',
    anoSerie: '7º Ano',
    componenteCurricular: 'História',
    arquivoOrigem: '',
    aprendizagensEssenciais: [{ codigo: 'AE1', descricao: '' }],
    habilidadesPrevias: [],
    habilidadesCurriculoPaulista: [],
    temasBimestre: [],
    aulas: [
      {
        numero: '01',
        titulo: '',
        conteudo: '',
        objetivos: '',
        habilidadePaulista: '',
        cobrancaSaresp: false,
        descritorSaresp: '',
        cobrancaSaeb: false,
        descritorSaeb: '',
        cobrancaProvaPaulista: false,
        descritorProvaPaulista: '',
        recursosSugeridos: '',
        livroEstudanteRef: '',
      },
    ],
    observacoes: '',
    publicadoPor: author,
    criadoEm: now,
    atualizadoEm: now,
  };
}

export const PrioritizedCurriculumManager: React.FC<PrioritizedCurriculumManagerProps> = ({
  schoolId,
  currentUser,
  curricula,
  activeYear,
  knownSeries = [],
  knownDisciplines = [],
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Hints for extraction (sempre sincronizado com o seletor de ano letivo 2026/2027)
  const [uploadYear, setUploadYear] = useState<number>(activeYear || new Date().getFullYear());
  const [uploadBimester, setUploadBimester] = useState<BimesterId>('1B');
  const [uploadSerie, setUploadSerie] = useState<string>('');
  const [uploadDiscipline, setUploadDiscipline] = useState<string>('');

  useEffect(() => {
    if (activeYear) setUploadYear(activeYear);
  }, [activeYear]);

  // Extraction & save state
  const [isParsing, setIsParsing] = useState(false);
  const [parsingLabel, setParsingLabel] = useState<string>('');
  const [parseProgress, setParseProgress] = useState<AsyncImportProgress | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [parseWarnings, setParseWarnings] = useState<string[]>([]);

  // Multi-slice PDF session state (para PDFs oficiais de 80–200 páginas com várias séries/bimestres)
  const [inspectedPdf, setInspectedPdf] = useState<InspectedPdfSession | null>(null);
  const [selectedSliceKeys, setSelectedSliceKeys] = useState<Set<string>>(new Set());
  const [publishedSliceKeys, setPublishedSliceKeys] = useState<Set<string>>(new Set());
  const [failedSliceErrors, setFailedSliceErrors] = useState<Record<string, string>>({});
  const [extractingSliceKey, setExtractingSliceKey] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<AsyncImportProgress | null>(null);
  const cancelBatchRef = useRef(false);

  // Tela de Pré-Validação (Dry-Run) em lote antes de gravar no banco
  const [dryRunBatch, setDryRunBatch] = useState<{
    fileName: string;
    anoLetivo: number;
    componenteCurricular: string;
    items: Array<{ sliceKey: string; entry: PrioritizedCurriculumEntry; warnings: string[] }>;
    failedSlices: Array<{ label: string; reason: string }>;
  } | null>(null);
  const [isPublishingBatch, setIsPublishingBatch] = useState(false);

  // Draft being reviewed/edited
  const [draft, setDraft] = useState<PrioritizedCurriculumEntry | null>(null);
  const [draftSourceSliceKey, setDraftSourceSliceKey] = useState<string | null>(null);
  const [mdTargetHint, setMdTargetHint] = useState<MaterialDigitalTargetHint | null>(null);
  const mdSectionRef = useRef<HTMLDivElement>(null);

  // Filters for published list
  const [filterBim, setFilterBim] = useState<string>('all');
  const [filterQuery, setFilterQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const dryRunBatchReport = useMemo(() => {
    if (!dryRunBatch) return null;
    const extraWarnings = dryRunBatch.items.flatMap(it =>
      it.warnings.map(w => `${it.entry.anoSerie} (${BIMESTER_LABELS[it.entry.bimestre]}): ${w}`)
    );
    return buildCurriculumDryRunSummary({
      entries: dryRunBatch.items.map(it => it.entry),
      extraWarnings,
      failedSlices: dryRunBatch.failedSlices,
      expectedMultiBimester: true,
    });
  }, [dryRunBatch]);

  const draftDryRunReport = useMemo(() => {
    if (!draft) return null;
    return buildCurriculumDryRunSummary({
      entries: [draft],
      extraWarnings: parseWarnings,
      expectedMultiBimester: false,
    });
  }, [draft, parseWarnings]);

  const seriesOptions = useMemo(() => {
    const merged = new Set<string>([...DEFAULT_SERIES, ...knownSeries, ...curricula.map(c => c.anoSerie).filter(Boolean)]);
    return Array.from(merged);
  }, [knownSeries, curricula]);

  const disciplineOptions = useMemo(() => {
    const merged = new Set<string>([...DEFAULT_DISCIPLINES, ...knownDisciplines, ...curricula.map(c => c.componenteCurricular).filter(Boolean)]);
    return Array.from(merged).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [knownDisciplines, curricula]);

  const filteredCurricula = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return [...curricula]
      .filter(c => {
        if (filterBim !== 'all' && c.bimestre !== filterBim) return false;
        if (!q) return true;
        return (
          c.componenteCurricular.toLowerCase().includes(q) ||
          c.anoSerie.toLowerCase().includes(q) ||
          (c.arquivoOrigem || '').toLowerCase().includes(q)
        );
      })
      .sort(
        (a, b) =>
          b.anoLetivo - a.anoLetivo ||
          a.bimestre.localeCompare(b.bimestre) ||
          a.anoSerie.localeCompare(b.anoSerie, 'pt-BR') ||
          a.componenteCurricular.localeCompare(b.componenteCurricular, 'pt-BR')
      );
  }, [curricula, filterBim, filterQuery]);

  const buildEntryFromApiData = (
    data: any,
    fileName: string,
    fallbackYear: number,
    fallbackBim: BimesterId,
    fallbackSerie: string,
    fallbackDiscipline: string
  ): PrioritizedCurriculumEntry => {
    const now = new Date().toISOString();
    return {
      id: `curr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      schoolId,
      anoLetivo: data.anoLetivo || fallbackYear,
      bimestre: (data.bimestre as BimesterId) || fallbackBim,
      anoSerie: data.anoSerie || fallbackSerie || '7º Ano',
      componenteCurricular: data.componenteCurricular || fallbackDiscipline || 'História',
      arquivoOrigem: fileName,
      aprendizagensEssenciais: Array.isArray(data.aprendizagensEssenciais) ? data.aprendizagensEssenciais : [],
      habilidadesPrevias: Array.isArray(data.habilidadesPrevias) ? data.habilidadesPrevias : [],
      habilidadesCurriculoPaulista: Array.isArray(data.habilidadesCurriculoPaulista) ? data.habilidadesCurriculoPaulista : [],
      temasBimestre: Array.isArray(data.temasBimestre) ? data.temasBimestre : [],
      aulas: Array.isArray(data.aulas) ? data.aulas : [],
      observacoes: '',
      publicadoPor: currentUser.name,
      criadoEm: now,
      atualizadoEm: now,
    };
  };

  const extractSingleSlice = async (
    session: InspectedPdfSession,
    slice: InspectedPdfSlice,
    options?: { openInDraft?: boolean }
  ): Promise<{ entry: PrioritizedCurriculumEntry; warnings: string[] }> => {
    await yieldToMainThread();

    const data = extractSeducSliceNatively(
      session.indexedPdf,
      slice.anoSerie,
      slice.bimestre,
      session.anoLetivo || uploadYear,
      session.componenteCurricular || uploadDiscipline || undefined
    );

    const warnings: string[] = Array.isArray(data.warnings) ? data.warnings : [];
    const entry = buildEntryFromApiData(
      data,
      session.fileName,
      session.anoLetivo || uploadYear,
      slice.bimestre,
      slice.anoSerie,
      session.componenteCurricular || uploadDiscipline
    );

    if (options?.openInDraft) {
      setParseWarnings(warnings);
      setDraftSourceSliceKey(slice.key);
      setDraft(entry);
    }

    return { entry, warnings };
  };

  const handleReviewSlice = async (slice: InspectedPdfSlice) => {
    if (!inspectedPdf || extractingSliceKey || batchProgress?.active) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setExtractingSliceKey(slice.key);
    try {
      await extractSingleSlice(inspectedPdf, slice, { openInDraft: true });
      setFailedSliceErrors(prev => {
        const next = { ...prev };
        delete next[slice.key];
        return next;
      });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      const msg = err?.message || 'Erro ao carregar recorte selecionado.';
      setErrorMsg(msg);
      setFailedSliceErrors(prev => ({
        ...prev,
        [slice.key]: msg,
      }));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setExtractingSliceKey(null);
    }
  };

  /**
   * Etapa 1 do Lote (Dry-Run): extrai os recortes selecionados em pequenos lotes assíncronos
   * cedendo controle ao navegador a cada recorte, SEM gravar ainda no banco.
   */
  const handlePrepareBatchDryRun = async () => {
    if (!inspectedPdf || batchProgress?.active || isPublishingBatch) return;
    const targets = inspectedPdf.slices.filter(s => selectedSliceKeys.has(s.key));
    if (targets.length === 0) {
      setErrorMsg('Marque pelo menos uma combinação de Série × Bimestre para extrair e pré-validar.');
      return;
    }

    setErrorMsg(null);
    setSuccessMsg(null);
    setDryRunBatch(null);
    cancelBatchRef.current = false;

    const startedAtMs = Date.now();
    const extractedItems: Array<{
      sliceKey: string;
      entry: PrioritizedCurriculumEntry;
      warnings: string[];
    }> = [];
    const failedSlices: Array<{ label: string; reason: string }> = [];

    for (let i = 0; i < targets.length; i++) {
      if (cancelBatchRef.current) break;
      const slice = targets[i];
      const sliceLabel = `${slice.anoSerie} · ${BIMESTER_LABELS[slice.bimestre]}`;

      setBatchProgress(
        buildProgressSnapshot({
          phase: 'extracting',
          current: i,
          total: targets.length,
          currentLabel: `Extraindo ${sliceLabel} (${slice.pageCount} págs)`,
          subLabel: `Recorte ${i + 1} de ${targets.length} · ${inspectedPdf.fileName}`,
          startedAtMs,
        })
      );
      await yieldToMainThread();

      try {
        const { entry, warnings } = await extractSingleSlice(inspectedPdf, slice, {
          openInDraft: false,
        });
        extractedItems.push({ sliceKey: slice.key, entry, warnings });
        setFailedSliceErrors(prev => {
          const next = { ...prev };
          delete next[slice.key];
          return next;
        });
      } catch (err: any) {
        const reason = err?.message || 'Falha na extração';
        failedSlices.push({ label: sliceLabel, reason });
        setFailedSliceErrors(prev => ({
          ...prev,
          [slice.key]: reason,
        }));
      }

      setBatchProgress(
        buildProgressSnapshot({
          phase: 'extracting',
          current: i + 1,
          total: targets.length,
          currentLabel: `Concluído: ${sliceLabel}`,
          subLabel: `Recorte ${i + 1} de ${targets.length} · Preparando conferência Dry-Run`,
          startedAtMs,
        })
      );
      await yieldToMainThread();
    }

    setBatchProgress(null);

    if (extractedItems.length === 0 && failedSlices.length > 0) {
      setErrorMsg(`Nenhum recorte pôde ser extraído (${failedSlices[0].reason}).`);
      return;
    }

    if (extractedItems.length > 0) {
      setDryRunBatch({
        fileName: inspectedPdf.fileName,
        anoLetivo: inspectedPdf.anoLetivo || uploadYear,
        componenteCurricular: inspectedPdf.componenteCurricular || uploadDiscipline,
        items: extractedItems,
        failedSlices,
      });
      setSuccessMsg(
        cancelBatchRef.current
          ? `Pré-validação pausada com ${extractedItems.length} recorte(s) extraído(s). Confira o resumo abaixo antes de confirmar ou descartar.`
          : `Pré-validação concluída (${extractedItems.length} recorte(s) pronto(s) para conferência). Nenhum dado foi gravado ainda.`
      );
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  /**
   * Etapa 2 do Lote: grava no banco SOMENTE após confirmação explícita na tela de Pré-Validação (Dry-Run).
   */
  const handleConfirmPublishDryRunBatch = async () => {
    if (!dryRunBatch || dryRunBatch.items.length === 0 || isPublishingBatch) return;

    const missingMeta = dryRunBatch.items.find(
      it => !it.entry.anoSerie.trim() || !it.entry.componenteCurricular.trim()
    );
    if (missingMeta) {
      setErrorMsg(
        'Há recorte(s) sem Ano/Série ou Componente Curricular preenchido. Revise ou descarte antes de publicar.'
      );
      return;
    }

    setIsPublishingBatch(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    cancelBatchRef.current = false;

    const startedAtMs = Date.now();
    const total = dryRunBatch.items.length;
    let okCount = 0;
    let totalAulasPublished = 0;
    const errors: string[] = [];

    try {
      for (let i = 0; i < total; i++) {
        if (cancelBatchRef.current) break;
        const item = dryRunBatch.items[i];
        const label = `${item.entry.componenteCurricular} · ${item.entry.anoSerie} (${BIMESTER_LABELS[item.entry.bimestre]})`;

        setBatchProgress(
          buildProgressSnapshot({
            phase: 'publishing',
            current: i,
            total,
            currentLabel: `Publicando ${label}`,
            subLabel: `Guia ${i + 1} de ${total} · Ano Letivo ${item.entry.anoLetivo}`,
            startedAtMs,
          })
        );
        await yieldToMainThread();

        try {
          await planningFirestoreService.saveCurriculum(schoolId, {
            ...item.entry,
            publicadoPor: currentUser.name,
          });
          okCount++;
          totalAulasPublished += item.entry.aulas.length;
          setPublishedSliceKeys(prev => new Set(prev).add(item.sliceKey));
          setSelectedSliceKeys(prev => {
            const next = new Set(prev);
            next.delete(item.sliceKey);
            return next;
          });
        } catch (err: any) {
          errors.push(`${label}: ${err?.message || 'Erro ao salvar'}`);
        }

        setBatchProgress(
          buildProgressSnapshot({
            phase: 'publishing',
            current: i + 1,
            total,
            currentLabel: `Publicado: ${label}`,
            subLabel: `${i + 1} de ${total} guia(s) gravado(s)`,
            startedAtMs,
          })
        );
        await yieldToMainThread();
      }

      if (okCount > 0) {
        registrarAuditoria(
          'PUBLICOU_CURRICULO_PRIORIZADO',
          'curriculo_priorizado',
          dryRunBatch.fileName,
          `${okCount} guia(s) publicado(s) após Dry-Run (${totalAulasPublished} aulas) · ${dryRunBatch.componenteCurricular || 'Currículo'} · Ano Letivo ${dryRunBatch.anoLetivo}`
        );
      }

      if (errors.length === 0) {
        setDryRunBatch(null);
        setSuccessMsg(
          `Publicação confirmada! ${okCount} guia(s) (${totalAulasPublished} aulas) de ${dryRunBatch.componenteCurricular || 'Currículo Priorizado'} (${dryRunBatch.anoLetivo}) já estão disponíveis na Base Curricular.`
        );
      } else {
        setErrorMsg(`Falha ao publicar ${errors.length} guia(s): ${errors[0]}`);
        if (okCount > 0) {
          setSuccessMsg(`${okCount} guia(s) publicado(s) com sucesso.`);
        }
      }
    } finally {
      setBatchProgress(null);
      setIsPublishingBatch(false);
    }
  };

  const handleDiscardDryRunBatch = () => {
    setDryRunBatch(null);
    setSuccessMsg('Importação descartada. Nenhum registro foi gravado na Base Curricular.');
  };

  const handleFileUpload = async (file: File) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setParseWarnings([]);
    setDryRunBatch(null);
    setIsParsing(true);
    setParsingLabel('Preparando leitura do arquivo...');
    const startedAtMs = Date.now();
    setParseProgress(
      buildProgressSnapshot({
        phase: 'reading',
        current: 0,
        total: 100,
        currentLabel: `Abrindo "${file.name}"...`,
        subLabel: 'Preparando leitura assíncrona em lotes',
        startedAtMs,
      })
    );

    try {
      if (!file || file.size === 0) {
        throw new Error(
          'O arquivo selecionado parece estar vazio ou ainda não foi baixado localmente (iCloud / Google Drive). Salve uma cópia na pasta Downloads ou Mesa e tente novamente.'
        );
      }

      if (file.size > 50 * 1024 * 1024) {
        throw new Error('O arquivo ultrapassa o limite de 50 MB. Envie o recorte do bimestre/série ou uma planilha.');
      }

      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      const isPdf = ext === 'pdf' || file.type === 'application/pdf';

      if (isPdf) {
        let pdfPayload: ArrayBuffer;
        try {
          pdfPayload = await file.arrayBuffer();
        } catch (readErr: any) {
          throw new Error(
            `O navegador não conseguiu ler o arquivo "${file.name}" (${readErr?.name || 'erro de leitura'}). Se ele estiver no iCloud/Google Drive ou aberto em outro programa, copie-o para a pasta Downloads e selecione novamente.`
          );
        }

        // Leitura e indexação 100% local no navegador (sem chamada /api) página a página
        setParsingLabel(`Indexando páginas localmente de "${file.name}"...`);
        const indexed = await indexCurriculumPdfInBrowser(pdfPayload, file.name, evt => {
          const totalPages = Math.max(1, Number(evt.totalPages) || 1);
          const page = Number(evt.page) || 0;
          const phaseText =
            evt.phase === 'classifying'
              ? `Classificando Séries e Bimestres (${totalPages} páginas lidas)`
              : `Lendo página ${page} de ${totalPages}`;
          setParsingLabel(`${phaseText} — ${file.name}`);
          setParseProgress(
            buildProgressSnapshot({
              phase: 'reading',
              current: evt.phase === 'classifying' ? totalPages : page,
              total: totalPages,
              currentLabel: phaseText,
              subLabel: `${file.name} · Leitura 100% local no navegador`,
              startedAtMs,
            })
          );
        });

        const detectedSlices: InspectedPdfSlice[] = Array.isArray(indexed.slices)
          ? indexed.slices.map(s => ({
              key: s.key,
              anoSerie: s.anoSerie,
              bimestre: s.bimestre as BimesterId,
              pageCount: s.pageCount,
              aePages: s.aePages,
              escopoPages: s.escopoPages,
              provaPaulistaPages: s.provaPaulistaPages,
              matrizPages: s.matrizPages,
              sarespSaebPages: s.sarespSaebPages,
              estimatedChars: s.estimatedChars,
            }))
          : [];
        const resolvedDiscipline = uploadDiscipline || indexed.componenteCurricular || '';
        const resolvedYear = indexed.anoLetivo || uploadYear;

        if (!uploadDiscipline && indexed.componenteCurricular) {
          setUploadDiscipline(indexed.componenteCurricular);
        }
        if (indexed.anoLetivo && indexed.anoLetivo !== uploadYear) {
          setUploadYear(indexed.anoLetivo);
        }

        const session: InspectedPdfSession = {
          pdfToken: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          fileName: indexed.fileName || file.name,
          totalPages: Number(indexed.totalPages) || 0,
          isScanned: Boolean(indexed.isScanned),
          componenteCurricular: resolvedDiscipline,
          anoLetivo: resolvedYear,
          etapa: indexed.etapa || '',
          parseDurationMs: Number(indexed.parseDurationMs) || 0,
          slices: detectedSlices,
          indexedPdf: indexed,
        };

        // Caso A: PDF oficial multi-série / multi-bimestre (ex: 81 ou 161 páginas!)
        if (!session.isScanned && detectedSlices.length > 1) {
          setInspectedPdf(session);
          setPublishedSliceKeys(new Set());
          setFailedSliceErrors({});
          const preSelected = detectedSlices.filter(s => {
            const matchSerie = !uploadSerie || s.anoSerie.toLowerCase() === uploadSerie.toLowerCase();
            return matchSerie;
          });
          setSelectedSliceKeys(new Set((preSelected.length > 0 ? preSelected : detectedSlices).map(s => s.key)));
          setSuccessMsg(
            `PDF indexado localmente em ${(session.parseDurationMs / 1000).toFixed(1)}s: ${session.totalPages} páginas e ${detectedSlices.length} recortes (Série × Bimestre). Clique em "Extrair e Pré-Validar (Dry-Run)" para conferir antes de gravar.`
          );
          return;
        }

        // Caso B: PDF com exatamente 1 recorte detectado (abre na tela de Pré-Validação/Revisão antes de gravar)
        if (!session.isScanned && detectedSlices.length === 1) {
          const singleLabel = `Extraindo ${detectedSlices[0].anoSerie} · ${BIMESTER_LABELS[detectedSlices[0].bimestre]} (${detectedSlices[0].pageCount} págs)`;
          setParsingLabel(singleLabel);
          setParseProgress(
            buildProgressSnapshot({
              phase: 'extracting',
              current: 95,
              total: 100,
              currentLabel: singleLabel,
              subLabel: `${file.name} · Leitura 100% local no navegador`,
              startedAtMs,
            })
          );
          await yieldToMainThread();
          await extractSingleSlice(session, detectedSlices[0], { openInDraft: true });
          return;
        }

        // Caso C: PDF digitalizado (imagem) ou layout não padronizado -> extração local de compatibilidade
        setParsingLabel('Extraindo conteúdo completo localmente do PDF...');
        setParseProgress(
          buildProgressSnapshot({
            phase: 'extracting',
            current: 95,
            total: 100,
            currentLabel: `Extraindo conteúdo completo de "${file.name}"`,
            subLabel: 'Modo local de compatibilidade (Pré-Validação Dry-Run)',
            startedAtMs,
          })
        );
        await yieldToMainThread();

        const genericData = extractGenericTextPdfLocally({
          indexed,
          anoLetivo: resolvedYear,
          bimestre: uploadBimester,
          anoSerie: uploadSerie || undefined,
          componenteCurricular: resolvedDiscipline || undefined,
        });

        setParseWarnings(Array.isArray(genericData.warnings) ? genericData.warnings : []);
        setDraftSourceSliceKey(null);
        setDraft(
          buildEntryFromApiData(
            genericData,
            file.name,
            resolvedYear,
            uploadBimester,
            uploadSerie,
            resolvedDiscipline
          )
        );
        return;
      }

      if (ext === 'xlsx' || ext === 'xls' || ext === 'csv' || ext === 'txt') {
        const parsedSheets: Array<{ name: string; rows: string[][] }> = [];
        try {
          if (ext === 'xlsx' || ext === 'xls') {
            const buffer = await file.arrayBuffer();
            const wb = XLSX.read(buffer, { type: 'array' });
            const totalSheets = Math.max(1, wb.SheetNames.length);
            for (let sIdx = 0; sIdx < wb.SheetNames.length; sIdx++) {
              const sheetName = wb.SheetNames[sIdx];
              setParsingLabel(`Lendo aba ${sIdx + 1} de ${totalSheets}: ${sheetName}`);
              setParseProgress(
                buildProgressSnapshot({
                  phase: 'reading',
                  current: sIdx + 1,
                  total: totalSheets + 1,
                  currentLabel: `Lendo aba ${sIdx + 1} de ${totalSheets}: ${sheetName}`,
                  subLabel: `${file.name} · Leitura 100% local no navegador`,
                  startedAtMs,
                })
              );
              await yieldToMainThread();
              const sheet = wb.Sheets[sheetName];
              const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
                header: 1,
                raw: false,
                defval: '',
              });
              const normalizedRows = rawRows.map(r =>
                Array.isArray(r) ? r.map(cell => String(cell ?? '').trim()) : []
              );
              if (normalizedRows.length > 0) {
                parsedSheets.push({ name: sheetName, rows: normalizedRows });
              }
            }
          } else {
            setParseProgress(
              buildProgressSnapshot({
                phase: 'reading',
                current: 1,
                total: 2,
                currentLabel: `Lendo arquivo texto/CSV: ${file.name}`,
                subLabel: 'Leitura 100% local · Preparando pré-validação',
                startedAtMs,
              })
            );
            await yieldToMainThread();
            const textContent = await file.text();
            parsedSheets.push({
              name: file.name,
              rows: parseCsvTextToRows(textContent),
            });
          }
        } catch (readErr: any) {
          throw new Error(
            `Não foi possível ler a planilha "${file.name}" (${readErr?.message || 'erro de leitura'}). Verifique se o arquivo não está corrompido ou somente na nuvem.`
          );
        }

        setParsingLabel('Estruturando planilha localmente...');
        setParseProgress(
          buildProgressSnapshot({
            phase: 'extracting',
            current: 92,
            total: 100,
            currentLabel: `Estruturando aulas e habilidades de "${file.name}"`,
            subLabel: 'Gerando resumo de Pré-Validação (Dry-Run)',
            startedAtMs,
          })
        );
        await yieldToMainThread();

        const data = parseCurriculumSpreadsheetInBrowser({
          fileName: file.name,
          sheets: parsedSheets,
          anoLetivo: uploadYear,
          bimestre: uploadBimester,
          anoSerie: uploadSerie || undefined,
          componenteCurricular: uploadDiscipline || undefined,
        });

        setParseWarnings(Array.isArray(data.warnings) ? data.warnings : []);
        setDraftSourceSliceKey(null);
        setDraft(buildEntryFromApiData(data, file.name, uploadYear, uploadBimester, uploadSerie, uploadDiscipline));
      } else {
        throw new Error('Formato não suportado. Envie arquivo PDF, Excel (.xlsx/.xls) ou CSV.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao processar arquivo.');
    } finally {
      setIsParsing(false);
      setParsingLabel('');
      setParseProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSaveDraft = async () => {
    if (!draft) return;
    if (!draft.anoSerie.trim() || !draft.componenteCurricular.trim()) {
      setErrorMsg('Informe o Ano/Série e o Componente Curricular antes de publicar.');
      return;
    }

    setIsSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await planningFirestoreService.saveCurriculum(schoolId, {
        ...draft,
        publicadoPor: currentUser.name,
      });
      registrarAuditoria(
        'PUBLICOU_CURRICULO_PRIORIZADO',
        'curriculo_priorizado',
        draft.id,
        `${draft.componenteCurricular} · ${draft.anoSerie} (${BIMESTER_LABELS[draft.bimestre]} · ${draft.anoLetivo}) · ${draft.aulas.length} aulas`
      );
      if (draftSourceSliceKey) {
        setPublishedSliceKeys(prev => new Set(prev).add(draftSourceSliceKey));
        setSelectedSliceKeys(prev => {
          const next = new Set(prev);
          next.delete(draftSourceSliceKey);
          return next;
        });
      }
      setSuccessMsg(
        `Guia publicado: ${draft.componenteCurricular} · ${draft.anoSerie} (${BIMESTER_LABELS[draft.bimestre]}). Professores já podem puxar esses dados automaticamente.`
      );
      setDraft(null);
      setDraftSourceSliceKey(null);
      setParseWarnings([]);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao salvar base curricular no servidor.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeleteEntry = async (id: string) => {
    setErrorMsg(null);
    try {
      await planningFirestoreService.deleteCurriculum(schoolId, id);
      setConfirmDeleteId(null);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Erro ao excluir registro curricular.');
    }
  };

  // Helpers to edit draft lists
  const updateSkillList = (
    field: 'aprendizagensEssenciais' | 'habilidadesPrevias' | 'habilidadesCurriculoPaulista',
    idx: number,
    patch: Partial<CurriculumSkillItem>
  ) => {
    setDraft(prev => {
      if (!prev) return prev;
      const list = [...(prev[field] || [])];
      list[idx] = { ...list[idx], ...patch };
      return { ...prev, [field]: list };
    });
  };

  const addSkillItem = (
    field: 'aprendizagensEssenciais' | 'habilidadesPrevias' | 'habilidadesCurriculoPaulista'
  ) => {
    setDraft(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        [field]: [...(prev[field] || []), { codigo: '', descricao: '' }],
      };
    });
  };

  const removeSkillItem = (
    field: 'aprendizagensEssenciais' | 'habilidadesPrevias' | 'habilidadesCurriculoPaulista',
    idx: number
  ) => {
    setDraft(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        [field]: (prev[field] || []).filter((_, i) => i !== idx),
      };
    });
  };

  const updateLesson = (idx: number, patch: Partial<PrioritizedCurriculumLesson>) => {
    setDraft(prev => {
      if (!prev) return prev;
      const aulas = [...prev.aulas];
      aulas[idx] = { ...aulas[idx], ...patch };
      return { ...prev, aulas };
    });
  };

  const addLesson = () => {
    setDraft(prev => {
      if (!prev) return prev;
      const nextNum = String(prev.aulas.length + 1).padStart(2, '0');
      return {
        ...prev,
        aulas: [
          ...prev.aulas,
          {
            numero: nextNum,
            titulo: '',
            conteudo: '',
            objetivos: '',
            habilidadePaulista: '',
            cobrancaSaresp: false,
            descritorSaresp: '',
            cobrancaSaeb: false,
            descritorSaeb: '',
            cobrancaProvaPaulista: false,
            descritorProvaPaulista: '',
            recursosSugeridos: '',
            livroEstudanteRef: '',
          },
        ],
      };
    });
  };

  const removeLesson = (idx: number) => {
    setDraft(prev => {
      if (!prev) return prev;
      return { ...prev, aulas: prev.aulas.filter((_, i) => i !== idx) };
    });
  };

  return (
    <div className="space-y-5">
      {errorMsg && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl px-4 py-3 text-xs font-medium flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg(null)} className="text-rose-500 hover:text-rose-700 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {successMsg && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl px-4 py-3 text-xs font-medium flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
          <button type="button" onClick={() => setSuccessMsg(null)} className="text-emerald-600 hover:text-emerald-800 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* TELA DE REVISÃO E PUBLICAÇÃO QUANDO HÁ RASCUNHO ATIVO */}
      {draft ? (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center">
                <BookOpen className="w-4.5 h-4.5" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Pré-Validação (Dry-Run) e Revisão do Guia do Currículo Priorizado
                </h2>
                <p className="text-xs text-slate-500">
                  {draft.arquivoOrigem ? `Arquivo: ${draft.arquivoOrigem}` : 'Cadastro manual'} · Nenhum dado foi gravado ainda — confira o resumo e confirme abaixo
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setDraft(null);
                  setDraftSourceSliceKey(null);
                  setParseWarnings([]);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300 cursor-pointer whitespace-nowrap"
              >
                Cancelar / Descartar Importação
              </button>
              <button
                type="button"
                onClick={handleSaveDraft}
                disabled={isSaving}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                <span>Confirmar e Publicar na Base Curricular</span>
              </button>
            </div>
          </div>

          <div className="p-5 space-y-6">
            {/* Resumo Estruturado de Pré-Validação (Dry-Run) */}
            {draftDryRunReport && (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ClipboardCheck className="w-4 h-4 text-indigo-700 shrink-0" />
                    <h3 className="text-xs font-bold uppercase tracking-wide text-indigo-950">
                      Resumo de Pré-Validação (Dry-Run)
                    </h3>
                  </div>
                  <span className="text-[11px] font-semibold text-indigo-800 tabular-nums">
                    {draft.anoSerie || 'Sem série'} · {BIMESTER_LABELS[draft.bimestre]} · Ano {draft.anoLetivo}
                  </span>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                    <p className="text-[11px] font-medium text-slate-500">Aulas identificadas</p>
                    <p className="text-base font-bold text-slate-900 tabular-nums">{draftDryRunReport.totalAulas}</p>
                  </div>
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                    <p className="text-[11px] font-medium text-slate-500">Aprendizagens Essenciais</p>
                    <p className="text-base font-bold text-slate-900 tabular-nums">{draftDryRunReport.totalAprendizagens}</p>
                  </div>
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                    <p className="text-[11px] font-medium text-slate-500">Dinâmicas / Links YouTube</p>
                    <p className="text-base font-bold text-slate-900 tabular-nums">
                      {draftDryRunReport.totalDinamicasAtivas} / {draftDryRunReport.totalYoutubeLinks}
                    </p>
                  </div>
                  <div className="rounded-lg bg-white border border-slate-200 px-3 py-2">
                    <p className="text-[11px] font-medium text-slate-500">Orientações de Condução</p>
                    <p className="text-base font-bold text-slate-900 tabular-nums">
                      {draftDryRunReport.totalConducaoOrientacoes}
                    </p>
                  </div>
                </div>

                {draftDryRunReport.warnings.length > 0 ? (
                  <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 text-xs text-amber-950 space-y-1.5">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>Alertas de pré-validação ({draftDryRunReport.warnings.length}) — confira antes de publicar:</span>
                    </div>
                    <ul className="list-disc pl-5 space-y-1 text-amber-900">
                      {draftDryRunReport.warnings.map(w => (
                        <li key={w.id}>
                          <strong>{w.scope}:</strong> {w.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-900 flex items-center gap-2 font-medium">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Todos os blocos obrigatórios foram preenchidos sem inconsistências detectadas.</span>
                  </div>
                )}
              </div>
            )}

            {/* Metadados principais */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wide mb-1">
                  Ano Letivo
                </label>
                <input
                  type="number"
                  value={draft.anoLetivo}
                  onChange={e => setDraft({ ...draft, anoLetivo: Number(e.target.value) || activeYear })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wide mb-1">
                  Bimestre
                </label>
                <select
                  value={draft.bimestre}
                  onChange={e => setDraft({ ...draft, bimestre: e.target.value as BimesterId })}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white focus:outline-none focus:border-indigo-500"
                >
                  {(['1B', '2B', '3B', '4B'] as BimesterId[]).map(b => (
                    <option key={b} value={b}>{BIMESTER_LABELS[b]}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wide mb-1">
                  Ano / Série
                </label>
                <input
                  type="text"
                  list="curriculum-series-list"
                  value={draft.anoSerie}
                  onChange={e => setDraft({ ...draft, anoSerie: e.target.value })}
                  placeholder="Ex: 7º Ano"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-600 uppercase tracking-wide mb-1">
                  Componente Curricular
                </label>
                <input
                  type="text"
                  list="curriculum-disciplines-list"
                  value={draft.componenteCurricular}
                  onChange={e => setDraft({ ...draft, componenteCurricular: e.target.value })}
                  placeholder="Ex: História"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            {/* Aprendizagens Essenciais + Habilidades Prévias */}
            {(() => {
              const draftSaebApplicable = isSaebApplicableDiscipline(draft.componenteCurricular);
              return (
                <>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                    {/* Aprendizagens Essenciais */}
                    <div className="rounded-xl border border-slate-200 p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                            Aprendizagens Essenciais ({draft.aprendizagensEssenciais.length})
                          </h3>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            {draftSaebApplicable
                              ? 'Sinalize AEs com foco em SARESP e SAEB (Português/Matemática).'
                              : 'Sinalize AEs com foco prioritário no SARESP.'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => addSkillItem('aprendizagensEssenciais')}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer shrink-0"
                        >
                          <Plus className="w-3.5 h-3.5" /> Adicionar
                        </button>
                      </div>
                      <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                        {draft.aprendizagensEssenciais.map((item, idx) => (
                          <div key={idx} className="rounded-lg border border-slate-200/90 bg-slate-50/40 p-2.5 space-y-2">
                            <div className="flex items-start gap-2">
                              <input
                                type="text"
                                value={item.codigo}
                                onChange={e => updateSkillList('aprendizagensEssenciais', idx, { codigo: e.target.value })}
                                placeholder="AE1"
                                className="w-20 shrink-0 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-bold text-slate-800"
                              />
                              <textarea
                                rows={2}
                                value={item.descricao}
                                onChange={e => updateSkillList('aprendizagensEssenciais', idx, { descricao: e.target.value })}
                                placeholder="Descrição da Aprendizagem Essencial..."
                                className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                              />
                              <button
                                type="button"
                                onClick={() => removeSkillItem('aprendizagensEssenciais', idx)}
                                className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                                title="Remover item"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className="flex flex-wrap items-center gap-3 pl-1">
                              <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-amber-800 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(item.focoSaresp)}
                                  onChange={e => updateSkillList('aprendizagensEssenciais', idx, { focoSaresp: e.target.checked })}
                                  className="rounded border-slate-300 text-amber-600"
                                />
                                Foco SARESP
                              </label>
                              {draftSaebApplicable && (
                                <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-violet-800 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(item.focoSaeb)}
                                    onChange={e => updateSkillList('aprendizagensEssenciais', idx, { focoSaeb: e.target.checked })}
                                    className="rounded border-slate-300 text-violet-600"
                                  />
                                  Foco SAEB
                                </label>
                              )}
                            </div>
                            {(item.focoSaresp || item.descritorSaresp || (draftSaebApplicable && (item.focoSaeb || item.descritorSaeb))) && (
                              <div className={`grid grid-cols-1 ${draftSaebApplicable && (item.focoSaeb || item.descritorSaeb) ? 'sm:grid-cols-2' : ''} gap-2`}>
                                {(item.focoSaresp || item.descritorSaresp) && (
                                  <input
                                    type="text"
                                    value={item.descritorSaresp || ''}
                                    onChange={e =>
                                      updateSkillList('aprendizagensEssenciais', idx, {
                                        descritorSaresp: e.target.value,
                                        focoSaresp: Boolean(e.target.value.trim()) || item.focoSaresp,
                                      })
                                    }
                                    placeholder="Descritor / Foco SARESP desta AE"
                                    className="px-2.5 py-1 rounded-md border border-amber-200 bg-amber-50/40 text-[11px] text-slate-800"
                                  />
                                )}
                                {draftSaebApplicable && (item.focoSaeb || item.descritorSaeb) && (
                                  <input
                                    type="text"
                                    value={item.descritorSaeb || ''}
                                    onChange={e =>
                                      updateSkillList('aprendizagensEssenciais', idx, {
                                        descritorSaeb: e.target.value,
                                        focoSaeb: Boolean(e.target.value.trim()) || item.focoSaeb,
                                      })
                                    }
                                    placeholder="Descritor / Foco SAEB desta AE"
                                    className="px-2.5 py-1 rounded-md border border-violet-200 bg-violet-50/40 text-[11px] text-slate-800"
                                  />
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                        {draft.aprendizagensEssenciais.length === 0 && (
                          <p className="text-xs text-slate-400 italic">Nenhuma aprendizagem essencial cadastrada.</p>
                        )}
                      </div>
                    </div>

                    {/* Habilidades de Conhecimento Prévio */}
                    <div className="rounded-xl border border-slate-200 p-4 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                          Habilidades Prévias / Apoio ({draft.habilidadesPrevias.length})
                        </h3>
                        <button
                          type="button"
                          onClick={() => addSkillItem('habilidadesPrevias')}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" /> Adicionar
                        </button>
                      </div>
                      <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                        {draft.habilidadesPrevias.map((item, idx) => (
                          <div key={idx} className="flex items-start gap-2">
                            <input
                              type="text"
                              value={item.codigo}
                              onChange={e => updateSkillList('habilidadesPrevias', idx, { codigo: e.target.value })}
                              placeholder="EF05HI02"
                              className="w-24 shrink-0 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-800"
                            />
                            <textarea
                              rows={2}
                              value={item.descricao}
                              onChange={e => updateSkillList('habilidadesPrevias', idx, { descricao: e.target.value })}
                              placeholder="Descrição da habilidade prévia..."
                              className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800"
                            />
                            <button
                              type="button"
                              onClick={() => removeSkillItem('habilidadesPrevias', idx)}
                              className="p-1.5 text-slate-400 hover:text-rose-600 cursor-pointer"
                              title="Remover item"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                        {draft.habilidadesPrevias.length === 0 && (
                          <p className="text-xs text-slate-400 italic">Nenhuma habilidade prévia cadastrada.</p>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Temas do Bimestre */}
                  <div className="rounded-xl border border-slate-200 p-4 space-y-2">
                    <label className="block text-xs font-bold text-slate-900 uppercase tracking-wide">
                      Temas Principais do Bimestre (um por linha)
                    </label>
                    <textarea
                      rows={3}
                      value={(draft.temasBimestre || []).join('\n')}
                      onChange={e =>
                        setDraft({
                          ...draft,
                          temasBimestre: e.target.value
                            .split('\n')
                            .map(l => l.trim())
                            .filter(Boolean),
                        })
                      }
                      placeholder="Ex: A formação histórico-geográfica do território brasileiro"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-800"
                    />
                  </div>

                  {/* Tabela de Aulas + Matrizes SARESP, SAEB (LP/Mat) & Prova Paulista */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                        Sequência de Aulas, Objetivos & Avaliações ({draftSaebApplicable ? 'SARESP · SAEB · Prova Paulista' : 'SARESP · Prova Paulista'}) ({draft.aulas.length})
                      </h3>
                      <button
                        type="button"
                        onClick={addLesson}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" /> Adicionar Aula
                      </button>
                    </div>

                    <div className="space-y-3">
                      {draft.aulas.map((aula, idx) => (
                        <div key={idx} className="rounded-xl border border-slate-200 p-3.5 bg-slate-50/40 space-y-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 flex-1 min-w-[220px]">
                              <input
                                type="text"
                                value={aula.numero}
                                onChange={e => updateLesson(idx, { numero: e.target.value })}
                                className="w-14 px-2 py-1 rounded-lg border border-slate-200 bg-white text-xs font-bold text-center text-slate-900 tabular-nums"
                                placeholder="01"
                              />
                              <input
                                type="text"
                                value={aula.titulo}
                                onChange={e => updateLesson(idx, { titulo: e.target.value })}
                                placeholder="Título oficial da aula"
                                className="flex-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-900"
                              />
                            </div>

                            <div className="flex flex-wrap items-center gap-3">
                              <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(aula.cobrancaSaresp)}
                                  onChange={e => updateLesson(idx, { cobrancaSaresp: e.target.checked })}
                                  className="rounded border-slate-300 text-amber-600"
                                />
                                SARESP
                              </label>
                              {(draftSaebApplicable || aula.cobrancaSaeb || aula.descritorSaeb) && (
                                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-violet-800 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(aula.cobrancaSaeb)}
                                    onChange={e => updateLesson(idx, { cobrancaSaeb: e.target.checked })}
                                    className="rounded border-slate-300 text-violet-600"
                                  />
                                  SAEB
                                </label>
                              )}
                              <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-800 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={Boolean(aula.cobrancaProvaPaulista)}
                                  onChange={e => updateLesson(idx, { cobrancaProvaPaulista: e.target.checked })}
                                  className="rounded border-slate-300 text-indigo-600"
                                />
                                Prova Paulista
                              </label>
                              <button
                                type="button"
                                onClick={() => removeLesson(idx)}
                                className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                title="Remover aula"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            <textarea
                              rows={2}
                              value={aula.conteudo}
                              onChange={e => updateLesson(idx, { conteudo: e.target.value })}
                              placeholder="Conteúdo da aula"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                            />
                            <textarea
                              rows={2}
                              value={aula.objetivos}
                              onChange={e => updateLesson(idx, { objetivos: e.target.value })}
                              placeholder="Objetivos de aprendizagem"
                              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                            />
                          </div>

                          <div className={`grid grid-cols-1 ${draftSaebApplicable || aula.cobrancaSaeb || aula.descritorSaeb ? 'md:grid-cols-4' : 'md:grid-cols-3'} gap-2.5`}>
                            <input
                              type="text"
                              value={aula.habilidadePaulista || ''}
                              onChange={e => updateLesson(idx, { habilidadePaulista: e.target.value })}
                              placeholder="Habilidade Currículo Paulista (ex: EF07MA04)"
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-800"
                            />
                            <input
                              type="text"
                              value={aula.descritorSaresp || ''}
                              onChange={e => updateLesson(idx, { descritorSaresp: e.target.value })}
                              placeholder="Descritor SARESP (se aplicável)"
                              className="px-2.5 py-1.5 rounded-lg border border-amber-200/80 bg-amber-50/30 text-xs text-slate-800"
                            />
                            {(draftSaebApplicable || aula.cobrancaSaeb || aula.descritorSaeb) && (
                              <input
                                type="text"
                                value={aula.descritorSaeb || ''}
                                onChange={e => updateLesson(idx, { descritorSaeb: e.target.value })}
                                placeholder="Descritor SAEB (LP/Matemática)"
                                className="px-2.5 py-1.5 rounded-lg border border-violet-200/80 bg-violet-50/30 text-xs text-slate-800"
                              />
                            )}
                            <input
                              type="text"
                              value={aula.descritorProvaPaulista || ''}
                              onChange={e => updateLesson(idx, { descritorProvaPaulista: e.target.value })}
                              placeholder="Descritor Prova Paulista (Matriz/Farol)"
                              className="px-2.5 py-1.5 rounded-lg border border-sky-200/80 bg-sky-50/30 text-xs text-slate-800"
                            />
                          </div>

                          {aula.materialDigital && (
                            <div className="rounded-lg border border-emerald-200/90 bg-emerald-50/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-950">
                              <div className="flex flex-wrap items-center gap-2 min-w-0">
                                <span className="font-bold text-emerald-800">
                                  Material Digital anexado ({aula.materialDigital.totalSlides || 0} slides)
                                </span>
                                {aula.materialDigital.videos.length > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 font-semibold">
                                    {aula.materialDigital.videos.length} vídeo(s)
                                  </span>
                                )}
                                {aula.materialDigital.tecnicasAtivas.length > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-white border border-emerald-200">
                                    {aula.materialDigital.tecnicasAtivas.slice(0, 2).join(' · ')}
                                  </span>
                                )}
                                {aula.materialDigital.naPratica && (
                                  <span className="px-1.5 py-0.5 rounded bg-white border border-emerald-200">
                                    Na Prática
                                  </span>
                                )}
                                {aula.materialDigital.conducaoProfessor.length > 0 && (
                                  <span className="px-1.5 py-0.5 rounded bg-white border border-emerald-200">
                                    {aula.materialDigital.conducaoProfessor.length} condução prof.
                                  </span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => updateLesson(idx, { materialDigital: undefined })}
                                className="text-emerald-700 hover:text-rose-700 font-semibold cursor-pointer shrink-0"
                              >
                                Desvincular slides
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      ) : (
        /* ZONA DE UPLOAD MASTER + PAINEL MULTI-SÉRIE + INCLUSÃO MANUAL */
        <div className="space-y-4">
          {inspectedPdf && (
            <div className="bg-white rounded-2xl border border-indigo-200 shadow-2xs overflow-hidden">
              <div className="px-5 py-4 border-b border-indigo-100 bg-indigo-50/50 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                    <Layers className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-sm font-bold text-slate-900 truncate">
                        Guia Oficial Indexado: {inspectedPdf.fileName}
                      </h2>
                      <span className="px-2 py-0.5 rounded-md bg-white border border-indigo-200 text-indigo-700 text-[11px] font-bold tabular-nums">
                        {inspectedPdf.totalPages} págs · {inspectedPdf.slices.length} recortes
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-0.5">
                      Leitura direta do PDF (sem IA): clique em Revisar Manualmente para abrir e editar qualquer recorte na hora, ou publique os selecionados em lote.
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={Boolean(batchProgress?.active)}
                  onClick={() => {
                    setInspectedPdf(null);
                    setSelectedSliceKeys(new Set());
                    setPublishedSliceKeys(new Set());
                    setFailedSliceErrors({});
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" /> Fechar Arquivo
                </button>
              </div>

              <div className="p-5 space-y-4">
                {/* Confirmação de Ano Letivo e Componente para o lote */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-end">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
                      Ano Letivo do Guia
                    </label>
                    <input
                      type="number"
                      value={inspectedPdf.anoLetivo}
                      disabled={Boolean(batchProgress?.active)}
                      onChange={e =>
                        setInspectedPdf(prev =>
                          prev ? { ...prev, anoLetivo: Number(e.target.value) || activeYear } : prev
                        )
                      }
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
                      Componente Curricular
                    </label>
                    <input
                      type="text"
                      list="curriculum-disciplines-list"
                      value={inspectedPdf.componenteCurricular}
                      disabled={Boolean(batchProgress?.active)}
                      onChange={e =>
                        setInspectedPdf(prev =>
                          prev ? { ...prev, componenteCurricular: e.target.value } : prev
                        )
                      }
                      placeholder="Ex: História"
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white"
                    />
                  </div>

                  <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                    <button
                      type="button"
                      disabled={Boolean(batchProgress?.active)}
                      onClick={() => setSelectedSliceKeys(new Set(inspectedPdf.slices.map(s => s.key)))}
                      className="px-2.5 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
                    >
                      Marcar todos
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(batchProgress?.active)}
                      onClick={() => setSelectedSliceKeys(new Set())}
                      className="px-2.5 py-2 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
                    >
                      Limpar
                    </button>
                  </div>
                </div>

                {/* Barra de progresso real (extração ou publicação em lote) */}
                {batchProgress?.active && (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 font-bold text-indigo-950 min-w-0">
                        <Loader2 className="w-4 h-4 animate-spin text-indigo-600 shrink-0" />
                        <span className="truncate">{batchProgress.currentLabel}</span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-800 tabular-nums">
                          <Clock className="w-3.5 h-3.5" /> {batchProgress.etaLabel}
                        </span>
                        <span className="text-xs font-bold text-indigo-950 tabular-nums">
                          {batchProgress.percent}%
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            cancelBatchRef.current = true;
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-indigo-200 text-indigo-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 font-semibold cursor-pointer whitespace-nowrap"
                        >
                          <Square className="w-3 h-3" /> Pausar
                        </button>
                      </div>
                    </div>
                    {batchProgress.subLabel && (
                      <p className="text-[11px] text-indigo-800 tabular-nums">{batchProgress.subLabel}</p>
                    )}
                    <div className="w-full h-2.5 rounded-full bg-indigo-100 overflow-hidden">
                      <div
                        className="h-full bg-indigo-600 transition-all duration-200"
                        style={{ width: `${batchProgress.percent}%` }}
                      />
                    </div>
                  </div>
                )}

                {/* TELA DE PRÉ-VALIDAÇÃO (DRY-RUN) ANTES DE GRAVAR NO BANCO */}
                {dryRunBatch && dryRunBatchReport && (
                  <div className="rounded-2xl border-2 border-indigo-300 bg-white overflow-hidden shadow-xs">
                    <div className="px-4 py-3.5 bg-indigo-50/80 border-b border-indigo-200 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
                          <ClipboardCheck className="w-5 h-5" />
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-sm font-bold text-slate-900">
                            Tela de Pré-Validação (Dry-Run) — Conferência Antes de Gravar
                          </h3>
                          <p className="text-xs text-slate-600">
                            {dryRunBatch.fileName} · {dryRunBatch.componenteCurricular || 'Componente não informado'} · Ano Letivo{' '}
                            <span className="font-semibold tabular-nums">{dryRunBatch.anoLetivo}</span> · Nenhum registro gravado ainda
                          </p>
                        </div>
                      </div>
                      <span className="px-2.5 py-1 rounded-md bg-white border border-indigo-200 text-indigo-800 text-[11px] font-bold tabular-nums">
                        {dryRunBatch.items.length} recorte(s) em memória
                      </span>
                    </div>

                    <div className="p-4 space-y-4">
                      {/* Indicadores extraídos */}
                      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                          <p className="text-[11px] font-semibold text-slate-500">Aulas identificadas</p>
                          <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                            {dryRunBatchReport.totalAulas}
                          </p>
                          <p className="text-[11px] text-slate-500 tabular-nums">
                            em {dryRunBatchReport.totalEntries} guia(s) · {dryRunBatchReport.totalAprendizagens} AEs
                          </p>
                        </div>
                        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                          <p className="text-[11px] font-semibold text-slate-500">Dinâmicas ativas</p>
                          <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                            {dryRunBatchReport.totalDinamicasAtivas}
                          </p>
                          <p className="text-[11px] text-slate-500">técnicas vinculadas às aulas</p>
                        </div>
                        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                          <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                            <Video className="w-3.5 h-3.5 text-rose-600" /> Links do YouTube
                          </p>
                          <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                            {dryRunBatchReport.totalYoutubeLinks}
                          </p>
                          <p className="text-[11px] text-slate-500 tabular-nums">
                            {dryRunBatchReport.totalVideoLinks} vídeo(s) no total
                          </p>
                        </div>
                        <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                          <p className="text-[11px] font-semibold text-slate-500">Orientações de condução</p>
                          <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                            {dryRunBatchReport.totalConducaoOrientacoes}
                          </p>
                          <p className="text-[11px] text-slate-500">roteiros docentes vinculados</p>
                        </div>
                      </div>

                      {/* Matriz Série/Ano × Bimestre */}
                      <div className="overflow-x-auto rounded-xl border border-slate-200">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-600 uppercase">
                            <tr>
                              <th className="px-3 py-2">Série / Ano</th>
                              {ALL_BIMESTERS.map(b => (
                                <th key={b} className="px-3 py-2 text-center tabular-nums">
                                  {BIMESTER_LABELS[b]}
                                </th>
                              ))}
                              <th className="px-3 py-2 text-right tabular-nums">Total Aulas</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {dryRunBatchReport.seriesRows.map(sRow => (
                              <tr key={sRow.anoSerie} className="bg-white">
                                <td className="px-3 py-2 font-bold text-slate-900">{sRow.anoSerie}</td>
                                {ALL_BIMESTERS.map(b => {
                                  const count = sRow.byBimester[b];
                                  return (
                                    <td key={b} className="px-3 py-2 text-center tabular-nums">
                                      {count > 0 ? (
                                        <span className="inline-block px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-900 font-bold">
                                          {count}
                                        </span>
                                      ) : (
                                        <span className="inline-block px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 font-semibold">
                                          0
                                        </span>
                                      )}
                                    </td>
                                  );
                                })}
                                <td className="px-3 py-2 text-right font-bold text-slate-900 tabular-nums">
                                  {sRow.totalAulas}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {/* Alertas em amarelo */}
                      {dryRunBatchReport.warnings.length > 0 ? (
                        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-1.5">
                          <div className="font-bold flex items-center gap-1.5">
                            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                            <span>
                              Alertas de Pré-Validação ({dryRunBatchReport.warnings.length}) — verifique bimestres ou blocos vazios antes de confirmar:
                            </span>
                          </div>
                          <ul className="list-disc pl-5 space-y-1 text-amber-900 max-h-40 overflow-y-auto">
                            {dryRunBatchReport.warnings.map(w => (
                              <li key={w.id}>
                                <strong>{w.scope}:</strong> {w.message}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : (
                        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs text-emerald-900 flex items-center gap-2 font-medium">
                          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                          <span>
                            Todos os recortes extraídos possuem aulas e blocos obrigatórios preenchidos sem alertas pendentes.
                          </span>
                        </div>
                      )}

                      {/* Botões finais de confirmação / descarte */}
                      <div className="pt-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                        <button
                          type="button"
                          disabled={isPublishingBatch}
                          onClick={handleDiscardDryRunBatch}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300 disabled:opacity-50 text-xs font-bold text-slate-700 cursor-pointer whitespace-nowrap"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Cancelar / Descartar Importação</span>
                        </button>

                        <button
                          type="button"
                          disabled={isPublishingBatch || dryRunBatchReport.hasBlockingMissingMeta}
                          onClick={handleConfirmPublishDryRunBatch}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                        >
                          {isPublishingBatch ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Save className="w-4 h-4" />
                          )}
                          <span>Confirmar e Publicar na Base Curricular ({dryRunBatch.items.length})</span>
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                {/* Grade de recortes detectados (Série × Bimestre) */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  {inspectedPdf.slices.map(slice => {
                    const checked = selectedSliceKeys.has(slice.key);
                    const done = publishedSliceKeys.has(slice.key);
                    const errText = failedSliceErrors[slice.key];
                    const isExtractingThis = extractingSliceKey === slice.key;

                    return (
                      <div
                        key={slice.key}
                        className={`rounded-xl border p-3 transition-colors flex flex-col justify-between gap-2.5 ${
                          done
                            ? 'border-emerald-200 bg-emerald-50/50'
                            : checked
                              ? 'border-indigo-300 bg-indigo-50/30'
                              : 'border-slate-200 bg-white'
                        }`}
                      >
                        <label className="flex items-start gap-2.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={Boolean(batchProgress?.active) || isPublishingBatch}
                            onChange={e => {
                              setSelectedSliceKeys(prev => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(slice.key);
                                else next.delete(slice.key);
                                return next;
                              });
                            }}
                            className="mt-0.5 rounded border-slate-300 text-indigo-600"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-xs font-bold text-slate-900">
                                {slice.anoSerie} · {BIMESTER_LABELS[slice.bimestre]}
                              </span>
                              {done && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                              {slice.pageCount} págs ({slice.aePages} AE · {slice.escopoPages} Escopo · {slice.provaPaulistaPages ?? slice.matrizPages} Prova Paulista{slice.sarespSaebPages ? ` · ${slice.sarespSaebPages} SARESP/SAEB` : ''})
                            </p>
                            {errText && (
                              <p className="text-[11px] text-rose-600 font-medium mt-1 line-clamp-2">{errText}</p>
                            )}
                          </div>
                        </label>

                        <button
                          type="button"
                          disabled={Boolean(batchProgress?.active) || Boolean(extractingSliceKey) || isPublishingBatch}
                          onClick={() => handleReviewSlice(slice)}
                          className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-700 disabled:opacity-50 text-[11px] font-bold text-slate-700 cursor-pointer"
                        >
                          {isExtractingThis ? (
                            <>
                              <Loader2 className="w-3 h-3 animate-spin" /> Carregando...
                            </>
                          ) : (
                            <>
                              <Pencil className="w-3 h-3" /> {done ? 'Revisar novamente' : 'Revisar Manualmente'}
                            </>
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>

                {/* Ação de extração + pré-validação em lote (Dry-Run) */}
                <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs text-slate-500 tabular-nums">
                    {selectedSliceKeys.size} selecionado(s) · {publishedSliceKeys.size} publicado(s) nesta sessão
                  </p>
                  <button
                    type="button"
                    disabled={
                      selectedSliceKeys.size === 0 ||
                      Boolean(batchProgress?.active) ||
                      Boolean(extractingSliceKey) ||
                      isPublishingBatch
                    }
                    onClick={handlePrepareBatchDryRun}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                  >
                    {batchProgress?.active ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ClipboardCheck className="w-4 h-4" />
                    )}
                    <span>
                      Extrair e Pré-Validar Selecionados ({selectedSliceKeys.size})
                    </span>
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-slate-900">
                  Importar Guia do Currículo Priorizado (SEDUC-SP)
                </h2>
                <InfoTooltip
                  title="Base Curricular Única (Perfil Master)"
                  content="Envie o PDF oficial completo (mesmo com 80 a 200 páginas) ou planilha do Guia do Currículo Priorizado. O sistema indexa as páginas em segundos, identifica cada Série e Bimestre e extrai Aprendizagens Essenciais, Habilidades Prévias, Aulas e Matrizes Prova Paulista/SARESP."
                />
              </div>

              <button
                type="button"
                onClick={() => {
                  setDraftSourceSliceKey(null);
                  setDraft(createEmptyCurriculum(schoolId, uploadYear, currentUser.name));
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Cadastrar Manualmente
              </button>
            </div>

            {/* Filtros / Dicas para orientar a extração */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
                  Ano Letivo
                </label>
                <input
                  type="number"
                  value={uploadYear}
                  onChange={e => setUploadYear(Number(e.target.value) || activeYear)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
                  Bimestre de Referência
                </label>
                <select
                  value={uploadBimester}
                  onChange={e => setUploadBimester(e.target.value as BimesterId)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900 bg-white"
                >
                  {(['1B', '2B', '3B', '4B'] as BimesterId[]).map(b => (
                    <option key={b} value={b}>{BIMESTER_LABELS[b]}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
                  Ano/Série (opcional)
                </label>
                <input
                  type="text"
                  list="curriculum-series-list"
                  value={uploadSerie}
                  onChange={e => setUploadSerie(e.target.value)}
                  placeholder="Detectar automaticamente ou escolher"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
                  Componente (opcional)
                </label>
                <input
                  type="text"
                  list="curriculum-disciplines-list"
                  value={uploadDiscipline}
                  onChange={e => setUploadDiscipline(e.target.value)}
                  placeholder="Detectar automaticamente ou escolher"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900"
                />
              </div>
            </div>

            {/* Dropzone */}
            <div
              onDragOver={e => e.preventDefault()}
              onDrop={e => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file && !isParsing) handleFileUpload(file);
              }}
              className="rounded-xl border-2 border-dashed border-slate-200 hover:border-indigo-300 bg-slate-50/60 p-6 flex flex-col sm:flex-row items-center justify-between gap-4 transition-colors"
            >
              <div className="flex items-center gap-3.5">
                <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center shrink-0">
                  {isParsing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Upload className="w-5 h-5" />}
                </div>
                <div>
                  <p className="text-sm font-bold text-slate-900">
                    {isParsing
                      ? parsingLabel || 'Lendo documento e estruturando Aprendizagens Essenciais, Aulas e Matrizes...'
                      : 'Enviar PDF oficial completo (mesmo 160+ págs), Excel (.xlsx) ou CSV'}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5 flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1"><FileText className="w-3.5 h-3.5" /> PDF multi-série / anual</span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1"><FileSpreadsheet className="w-3.5 h-3.5" /> Planilha XLSX/CSV</span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1 text-indigo-600 font-medium"><Sparkles className="w-3.5 h-3.5" /> Indexação instantânea + lote</span>
                  </p>
                </div>
              </div>

              <div className="shrink-0">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.xlsx,.xls,.csv,.txt,application/pdf"
                  onChange={e => {
                    const f = e.target.files?.[0];
                    if (f) handleFileUpload(f);
                  }}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={isParsing || Boolean(batchProgress?.active) || isPublishingBatch}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
                >
                  <Upload className="w-4 h-4" />
                  <span>{isParsing ? 'Lendo em lotes...' : 'Selecionar Arquivo'}</span>
                </button>
              </div>
            </div>

            {/* Barra de Progresso Real (página/aba atual, percentual e estimativa de conclusão) */}
            {parseProgress?.active && (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 font-bold text-indigo-950 min-w-0">
                    <Loader2 className="w-4 h-4 animate-spin text-indigo-600 shrink-0" />
                    <span className="truncate">{parseProgress.currentLabel}</span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-800 tabular-nums">
                      <Clock className="w-3.5 h-3.5" /> {parseProgress.etaLabel}
                    </span>
                    <span className="text-xs font-bold text-indigo-950 tabular-nums">
                      {parseProgress.percent}%
                    </span>
                  </div>
                </div>
                {parseProgress.subLabel && (
                  <p className="text-[11px] text-indigo-800 truncate">{parseProgress.subLabel}</p>
                )}
                <div className="w-full h-2.5 rounded-full bg-indigo-100 overflow-hidden">
                  <div
                    className="h-full bg-indigo-600 transition-all duration-200"
                    style={{ width: `${parseProgress.percent}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          <div ref={mdSectionRef}>
            <MaterialDigitalBatchUploader
              schoolId={schoolId}
              currentUser={currentUser}
              curricula={curricula}
              activeYear={activeYear}
              targetHint={mdTargetHint}
              onClearTargetHint={() => setMdTargetHint(null)}
              onSuccessMessage={msg => {
                if (msg) setSuccessMsg(msg);
              }}
              onErrorMessage={msg => {
                if (msg) setErrorMsg(msg);
              }}
            />
          </div>
        </div>
      )}

      {/* LISTAGEM DOS GUIAS PUBLICADOS */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-slate-900">
              Guias Publicados ({filteredCurricula.length})
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filterQuery}
                onChange={e => setFilterQuery(e.target.value)}
                placeholder="Buscar disciplina ou série..."
                className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-800 w-52 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50">
              <Filter className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={filterBim}
                onChange={e => setFilterBim(e.target.value)}
                className="text-xs font-semibold text-slate-700 bg-transparent focus:outline-none"
              >
                <option value="all">Todos os bimestres</option>
                {(['1B', '2B', '3B', '4B'] as BimesterId[]).map(b => (
                  <option key={b} value={b}>{BIMESTER_LABELS[b]}</option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {filteredCurricula.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <BookOpen className="w-8 h-8 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-700">Nenhum Guia do Currículo Priorizado publicado</p>
            <p className="text-xs text-slate-500">
              Envie um arquivo PDF/Excel acima para liberar o pré-preenchimento automático para os docentes.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredCurricula.map(entry => {
              const saebApplicable = isSaebApplicableDiscipline(entry.componenteCurricular);
              const sarespLessonCount = entry.aulas.filter(a => a.cobrancaSaresp || Boolean(a.descritorSaresp?.trim())).length;
              const sarespAeCount = entry.aprendizagensEssenciais.filter(ae => ae.focoSaresp || Boolean(ae.descritorSaresp?.trim())).length;
              const sarespTotal = Math.max(sarespLessonCount, sarespAeCount);

              const saebLessonCount = saebApplicable
                ? entry.aulas.filter(a => a.cobrancaSaeb || Boolean(a.descritorSaeb?.trim())).length
                : 0;
              const saebAeCount = saebApplicable
                ? entry.aprendizagensEssenciais.filter(ae => ae.focoSaeb || Boolean(ae.descritorSaeb?.trim())).length
                : 0;
              const saebTotal = Math.max(saebLessonCount, saebAeCount);

              const ppCount = entry.aulas.filter(a => a.cobrancaProvaPaulista || Boolean(a.descritorProvaPaulista?.trim())).length;
              const mdCount = entry.aulas.filter(a => Boolean(a.materialDigital)).length;
              return (
                <div key={entry.id} className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-slate-50/70 transition-colors">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-slate-900">
                        {entry.componenteCurricular} · {entry.anoSerie}
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-700 border border-indigo-100 text-[11px] font-bold">
                        {BIMESTER_LABELS[entry.bimestre]} {entry.anoLetivo}
                      </span>
                      {mdCount > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200/80 text-[11px] font-bold tabular-nums">
                          Material Digital: {mdCount}/{entry.aulas.length}
                        </span>
                      )}
                      {sarespTotal > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200/80 text-[11px] font-bold tabular-nums">
                          {sarespLessonCount > 0 ? `${sarespLessonCount} aulas SARESP` : `${sarespAeCount} AE SARESP`}
                        </span>
                      )}
                      {saebApplicable && saebTotal > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-violet-50 text-violet-800 border border-violet-200/80 text-[11px] font-bold tabular-nums">
                          {saebLessonCount > 0 ? `${saebLessonCount} aulas SAEB` : `${saebAeCount} AE SAEB`}
                        </span>
                      )}
                      {ppCount > 0 && (
                        <span className="px-2 py-0.5 rounded-md bg-sky-50 text-sky-800 border border-sky-200/80 text-[11px] font-bold tabular-nums">
                          {ppCount} Prova Paulista
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {entry.aulas.length} aulas · {entry.aprendizagensEssenciais.length} Aprendizagens Essenciais · {entry.habilidadesPrevias.length} Habilidades Prévias
                      {entry.atualizadoEm ? ` · Atualizado em ${formatIsoDateBr(entry.atualizadoEm)}` : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setDraft(null);
                        setMdTargetHint({
                          curriculumId: entry.id,
                          anoLetivo: entry.anoLetivo,
                          bimestre: entry.bimestre,
                          anoSerie: entry.anoSerie,
                          componenteCurricular: entry.componenteCurricular,
                        });
                        setTimeout(() => {
                          mdSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }, 80);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50/70 hover:bg-emerald-100 text-xs font-semibold text-emerald-800 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" /> Material Digital
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setDraft(JSON.parse(JSON.stringify(entry)));
                        setParseWarnings([]);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 hover:bg-indigo-50 hover:border-indigo-200 hover:text-indigo-700 text-xs font-semibold text-slate-700 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" /> Editar
                    </button>

                    {confirmDeleteId === entry.id ? (
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => handleDeleteEntry(entry.id)}
                          className="px-2.5 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold cursor-pointer"
                        >
                          Confirmar
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="px-2 py-1.5 rounded-lg border border-slate-200 text-xs text-slate-600 cursor-pointer"
                        >
                          Não
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(entry.id)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer"
                        title="Excluir guia"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Datalists compartilhados */}
      <datalist id="curriculum-series-list">
        {seriesOptions.map(s => <option key={s} value={s} />)}
      </datalist>
      <datalist id="curriculum-disciplines-list">
        {disciplineOptions.map(d => <option key={d} value={d} />)}
      </datalist>
    </div>
  );
};
