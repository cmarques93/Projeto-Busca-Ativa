import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileArchive,
  FileText,
  FolderUp,
  Layers,
  Loader2,
  Presentation,
  Save,
  Square,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import {
  BimesterId,
  MaterialDigitalLessonData,
  PrioritizedCurriculumEntry,
  PrioritizedCurriculumLesson,
  UserSession,
} from '../types';
import { planningFirestoreService } from '../lib/planningFirestoreService';
import { registrarAuditoria } from '../lib/auditService';
import {
  BIMESTER_LABELS,
  findMatchingCurriculum,
  isSameDiscipline,
  isSameSeries,
} from '../utils/planningUtils';
import {
  extractPptxSlidesInBrowser,
  parseMaterialDigitalFromSlides,
  unpackMaterialDigitalFiles,
} from '../utils/materialDigitalParser';
import {
  ALL_BIMESTERS,
  AsyncImportProgress,
  buildMaterialDigitalDryRunSummary,
  buildProgressSnapshot,
  yieldToMainThread,
} from '../utils/importBatchUtils';
import { extractMaterialDigitalSlidesInBrowser } from '../utils/browserPdfEngine';
import { InfoTooltip } from './InfoTooltip';

export interface MaterialDigitalTargetHint {
  anoLetivo?: number;
  bimestre?: BimesterId;
  anoSerie?: string;
  componenteCurricular?: string;
  curriculumId?: string;
}

interface MaterialDigitalBatchUploaderProps {
  schoolId: string;
  currentUser: UserSession;
  curricula: PrioritizedCurriculumEntry[];
  activeYear: number;
  targetHint?: MaterialDigitalTargetHint | null;
  onClearTargetHint?: () => void;
  onSuccessMessage?: (msg: string) => void;
  onErrorMessage?: (msg: string) => void;
}

interface ExtractedMdRow {
  id: string;
  selected: boolean;
  fileName: string;
  folderPath: string;
  sourceExt: 'pdf' | 'pptx';
  anoSerie: string;
  bimestre: BimesterId;
  componenteCurricular: string;
  aulaNumero: string;
  titulo: string;
  lessonData: MaterialDigitalLessonData;
  warnings: string[];
}

function normLessonNumKey(raw?: string): string {
  const digits = String(raw || '').match(/\d+/)?.[0];
  if (!digits) return String(raw || '').trim().toLowerCase();
  return String(Number(digits)).padStart(2, '0');
}

export const MaterialDigitalBatchUploader: React.FC<MaterialDigitalBatchUploaderProps> = ({
  schoolId,
  currentUser,
  curricula,
  activeYear,
  targetHint,
  onClearTargetHint,
  onSuccessMessage,
  onErrorMessage,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef(false);

  const [hintYear, setHintYear] = useState<number>(targetHint?.anoLetivo || activeYear || new Date().getFullYear());
  const [hintBim, setHintBim] = useState<BimesterId>(targetHint?.bimestre || '1B');
  const [hintSerie, setHintSerie] = useState<string>(targetHint?.anoSerie || '');
  const [hintDiscipline, setHintDiscipline] = useState<string>(targetHint?.componenteCurricular || '');

  const [queueProgress, setQueueProgress] = useState<AsyncImportProgress | null>(null);
  const [extractedRows, setExtractedRows] = useState<ExtractedMdRow[]>([]);
  const [failedFiles, setFailedFiles] = useState<Array<{ fileName: string; reason: string }>>([]);
  const [isPublishing, setIsPublishing] = useState(false);

  useEffect(() => {
    if (!targetHint?.anoLetivo && activeYear) {
      setHintYear(activeYear);
    }
  }, [activeYear, targetHint?.anoLetivo]);

  useEffect(() => {
    if (!targetHint) return;
    if (targetHint.anoLetivo) setHintYear(targetHint.anoLetivo);
    if (targetHint.bimestre) setHintBim(targetHint.bimestre);
    if (targetHint.anoSerie) setHintSerie(targetHint.anoSerie);
    if (targetHint.componenteCurricular) setHintDiscipline(targetHint.componenteCurricular);
  }, [targetHint]);

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    if (!fileList || fileList.length === 0 || queueProgress?.active) return;

    onErrorMessage?.('');
    onSuccessMessage?.('');
    setFailedFiles([]);
    cancelRef.current = false;

    const unpackStartedAt = Date.now();
    try {
      setQueueProgress(
        buildProgressSnapshot({
          phase: 'unpacking',
          current: 0,
          total: Math.max(1, fileList.length),
          currentLabel: 'Descompactando e listando aulas (.zip, .pptx, .pdf)...',
          subLabel: 'Processamento assíncrono em pequenos lotes',
          startedAtMs: unpackStartedAt,
        })
      );

      const { files: unpacked, skippedCount, cancelled: unpackCancelled } =
        await unpackMaterialDigitalFiles(
          fileList,
          evt => {
            setQueueProgress(
              buildProgressSnapshot({
                phase: 'unpacking',
                current: evt.current,
                total: evt.total,
                currentLabel: `Descompactando (${evt.current}/${evt.total}): ${evt.fileName}`,
                subLabel: 'Extraindo arquivos do pacote ZIP sem travar o navegador',
                startedAtMs: unpackStartedAt,
              })
            );
          },
          () => cancelRef.current
        );

      if (unpackCancelled && unpacked.length === 0) {
        onSuccessMessage?.('Descompactação cancelada antes da leitura das aulas.');
        return;
      }

      if (unpacked.length === 0) {
        setQueueProgress(null);
        onErrorMessage?.(
          'Nenhum arquivo .pdf ou .pptx de aula foi encontrado na seleção/pasta compactada.'
        );
        return;
      }

      const newRows: ExtractedMdRow[] = [];
      const errors: Array<{ fileName: string; reason: string }> = [];
      const readStartedAt = Date.now();

      for (let i = 0; i < unpacked.length; i++) {
        if (cancelRef.current) break;
        const item = unpacked[i];
        setQueueProgress(
          buildProgressSnapshot({
            phase: 'reading',
            current: i,
            total: unpacked.length,
            currentLabel: `Lendo ${item.ext.toUpperCase()} (${i + 1}/${unpacked.length}): ${item.name}`,
            subLabel: item.folderPath ? `Pasta: ${item.folderPath}` : 'Extraindo slides e dinâmicas',
            startedAtMs: readStartedAt,
          })
        );
        await yieldToMainThread();

        try {
          let parsed: {
            metadata: {
              anoSerie: string;
              bimestre: BimesterId | null;
              componenteCurricular: string;
              aulaNumero: string;
              titulo: string;
            };
            lessonData: MaterialDigitalLessonData;
            warnings: string[];
          };

          if (item.ext === 'pptx') {
            // 100% no navegador via JSZip cedendo controle ao navegador a cada lote de slides
            const slides = await extractPptxSlidesInBrowser(item.blob, (slideIdx, totalSlides) => {
              setQueueProgress(
                buildProgressSnapshot({
                  phase: 'reading',
                  current: i + slideIdx / Math.max(1, totalSlides),
                  total: unpacked.length,
                  currentLabel: `Lendo PPTX (${i + 1}/${unpacked.length}): ${item.name}`,
                  subLabel: `Slide ${slideIdx} de ${totalSlides} · Extraindo dinâmicas, vídeos e notas`,
                  startedAtMs: readStartedAt,
                })
              );
            });
            if (slides.length === 0) {
              throw new Error('Apresentação sem slides legíveis.');
            }
            parsed = parseMaterialDigitalFromSlides(slides, item.name, item.folderPath, {
              anoSerie: hintSerie || undefined,
              bimestre: hintBim,
              componenteCurricular: hintDiscipline || undefined,
            });
          } else {
            // Leitura 100% local no navegador via PDF.js (sem rota /api) cedendo controle a cada lote de slides
            if (item.size > 50 * 1024 * 1024) {
              throw new Error('Arquivo PDF maior que 50 MB.');
            }
            const buffer = await item.blob.arrayBuffer();
            const slides = await extractMaterialDigitalSlidesInBrowser(buffer, (slideIdx, totalSlides) => {
              setQueueProgress(
                buildProgressSnapshot({
                  phase: 'reading',
                  current: i + slideIdx / Math.max(1, totalSlides),
                  total: unpacked.length,
                  currentLabel: `Lendo PDF (${i + 1}/${unpacked.length}): ${item.name}`,
                  subLabel: `Slide ${slideIdx} de ${totalSlides} · Leitura 100% local no navegador`,
                  startedAtMs: readStartedAt,
                })
              );
            });
            if (slides.length === 0) {
              throw new Error('PDF sem páginas legíveis.');
            }
            parsed = parseMaterialDigitalFromSlides(slides, item.name, item.folderPath, {
              anoSerie: hintSerie || undefined,
              bimestre: hintBim,
              componenteCurricular: hintDiscipline || undefined,
            });
          }

          const resolvedSerie = parsed.metadata.anoSerie || hintSerie || '';
          const resolvedBim: BimesterId = parsed.metadata.bimestre || hintBim;
          const resolvedDisc = parsed.metadata.componenteCurricular || hintDiscipline || '';
          const resolvedNum = parsed.metadata.aulaNumero || String(i + 1).padStart(2, '0');
          const resolvedTitle =
            parsed.metadata.titulo ||
            parsed.lessonData.tituloSlide ||
            item.name.replace(/\.(pdf|pptx)$/i, '');

          newRows.push({
            id: `md_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`,
            selected: true,
            fileName: item.name,
            folderPath: item.folderPath,
            sourceExt: item.ext,
            anoSerie: resolvedSerie,
            bimestre: resolvedBim,
            componenteCurricular: resolvedDisc,
            aulaNumero: resolvedNum,
            titulo: resolvedTitle,
            lessonData: parsed.lessonData,
            warnings: parsed.warnings,
          });
        } catch (err: any) {
          errors.push({
            fileName: item.folderPath ? `${item.folderPath}/${item.name}` : item.name,
            reason: err?.message || 'Erro ao processar arquivo.',
          });
        }

        setQueueProgress(
          buildProgressSnapshot({
            phase: 'reading',
            current: i + 1,
            total: unpacked.length,
            currentLabel: `Processado (${i + 1}/${unpacked.length}): ${item.name}`,
            subLabel: 'Preparando tela de Pré-Validação (Dry-Run)',
            startedAtMs: readStartedAt,
          })
        );
        await yieldToMainThread();
      }

      setExtractedRows(prev => [...prev, ...newRows]);
      setFailedFiles(errors);

      if (newRows.length > 0) {
        const extraSkip = skippedCount > 0 ? ` (${skippedCount} arquivo(s) de outros formatos ignorado(s))` : '';
        onSuccessMessage?.(
          `${newRows.length} aula(s) do Material Digital lidas localmente${extraSkip}. Confira o resumo de Pré-Validação (Dry-Run) abaixo antes de gravar.`
        );
      } else if (errors.length > 0) {
        onErrorMessage?.(`Não foi possível extrair os arquivos selecionados (${errors[0].reason}).`);
      }
    } catch (err: any) {
      onErrorMessage?.(err?.message || 'Erro ao descompactar os arquivos do Material Digital.');
    } finally {
      setQueueProgress(null);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const applyBulkMetadata = (patch: Partial<Pick<ExtractedMdRow, 'anoSerie' | 'bimestre' | 'componenteCurricular'>>) => {
    setExtractedRows(prev =>
      prev.map(r => (r.selected ? { ...r, ...patch } : r))
    );
  };

  const updateRow = (id: string, patch: Partial<ExtractedMdRow>) => {
    setExtractedRows(prev => prev.map(r => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeRow = (id: string) => {
    setExtractedRows(prev => prev.filter(r => r.id !== id));
  };

  const selectedRows = useMemo(() => extractedRows.filter(r => r.selected), [extractedRows]);

  const groupedPreview = useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        componenteCurricular: string;
        anoSerie: string;
        bimestre: BimesterId;
        rows: ExtractedMdRow[];
        matchedCurriculum?: PrioritizedCurriculumEntry;
      }
    >();

    for (const row of selectedRows) {
      const disc = row.componenteCurricular.trim() || 'Sem componente';
      const serie = row.anoSerie.trim() || 'Sem série';
      const key = `${disc.toLowerCase()}|${serie.toLowerCase()}|${row.bimestre}`;
      const existing = groups.get(key);
      if (existing) {
        existing.rows.push(row);
      } else {
        const matched =
          row.componenteCurricular.trim() && row.anoSerie.trim()
            ? findMatchingCurriculum(curricula, {
                curriculoRefId:
                  targetHint?.curriculumId &&
                  isSameDiscipline(targetHint.componenteCurricular, disc) &&
                  isSameSeries(targetHint.anoSerie, serie) &&
                  targetHint.bimestre === row.bimestre
                    ? targetHint.curriculumId
                    : undefined,
                bimestre: row.bimestre,
                anoSerie: serie,
                componenteCurricular: disc,
                anoLetivo: hintYear,
              })
            : undefined;
        groups.set(key, {
          key,
          componenteCurricular: disc,
          anoSerie: serie,
          bimestre: row.bimestre,
          rows: [row],
          matchedCurriculum: matched,
        });
      }
    }

    return Array.from(groups.values());
  }, [selectedRows, curricula, hintYear, targetHint]);

  const dryRunSummary = useMemo(
    () =>
      buildMaterialDigitalDryRunSummary({
        selectedRows,
        groupedPreview,
        failedFiles,
      }),
    [selectedRows, groupedPreview, failedFiles]
  );

  const handleDiscardImport = () => {
    setExtractedRows([]);
    setFailedFiles([]);
    onSuccessMessage?.('Importação do Material Digital descartada. Nenhum dado foi gravado na Base Curricular.');
  };

  const handlePublishMaterialDigital = async () => {
    if (selectedRows.length === 0 || isPublishing) return;

    const missingMeta = selectedRows.find(
      r => !r.componenteCurricular.trim() || !r.anoSerie.trim() || !r.aulaNumero.trim()
    );
    if (missingMeta) {
      onErrorMessage?.(
        `Preencha Componente, Ano/Série e Nº da Aula em "${missingMeta.fileName}" antes de confirmar (você pode usar "Aplicar filtros acima a todas").`
      );
      return;
    }

    setIsPublishing(true);
    onErrorMessage?.('');
    onSuccessMessage?.('');
    cancelRef.current = false;

    const publishStartedAt = Date.now();
    try {
      let updatedGuides = 0;
      let createdGuides = 0;
      let totalLessonsLinked = 0;

      for (let gIdx = 0; gIdx < groupedPreview.length; gIdx++) {
        if (cancelRef.current) break;
        const group = groupedPreview[gIdx];
        const groupLabel = `${group.componenteCurricular} · ${group.anoSerie} (${BIMESTER_LABELS[group.bimestre]})`;

        setQueueProgress(
          buildProgressSnapshot({
            phase: 'publishing',
            current: gIdx,
            total: groupedPreview.length,
            currentLabel: `Publicando ${groupLabel}`,
            subLabel: `Bloco ${gIdx + 1} de ${groupedPreview.length} (${group.rows.length} aula(s))`,
            startedAtMs: publishStartedAt,
          })
        );
        await yieldToMainThread();

        const now = new Date().toISOString();
        const existingGuide = group.matchedCurriculum
          ? (JSON.parse(JSON.stringify(group.matchedCurriculum)) as PrioritizedCurriculumEntry)
          : null;

        const baseEntry: PrioritizedCurriculumEntry = existingGuide || {
          id: `curr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          schoolId,
          anoLetivo: hintYear,
          bimestre: group.bimestre,
          anoSerie: group.anoSerie,
          componenteCurricular: group.componenteCurricular,
          arquivoOrigem: `Material Digital (${group.rows.length} aulas)`,
          aprendizagensEssenciais: [],
          habilidadesPrevias: [],
          habilidadesCurriculoPaulista: [],
          temasBimestre: [],
          aulas: [],
          observacoes: '',
          publicadoPor: currentUser.name,
          criadoEm: now,
          atualizadoEm: now,
        };

        const aulas = [...(baseEntry.aulas || [])];
        const temasSet = new Set<string>(baseEntry.temasBimestre || []);

        for (const row of group.rows) {
          const targetNumKey = normLessonNumKey(row.aulaNumero);
          const md = row.lessonData;
          const idx = aulas.findIndex(a => normLessonNumKey(a.numero) === targetNumKey);

          const mdRecursosParts: string[] = [];
          if (md.videos.length > 0) {
            mdRecursosParts.push(
              `Vídeos: ${md.videos
                .slice(0, 2)
                .map(v => v.titulo)
                .join('; ')}`
            );
          }
          if (md.tecnicasAtivas.length > 0) {
            mdRecursosParts.push(`Dinâmicas: ${md.tecnicasAtivas.slice(0, 3).join(', ')}`);
          }
          const mdRecursosSummary = mdRecursosParts.join(' · ');
          const mdBookRef = md.livroReferencias[0] || '';

          if (idx >= 0) {
            const cur = aulas[idx];
            aulas[idx] = {
              ...cur,
              titulo: cur.titulo?.trim() || row.titulo,
              conteudo:
                cur.conteudo?.trim() ||
                (md.conteudosSlide.length > 0 ? md.conteudosSlide.join(' ') : row.titulo),
              objetivos:
                cur.objetivos?.trim() ||
                (md.objetivosSlide.length > 0 ? md.objetivosSlide.join(' ') : ''),
              habilidadePaulista: cur.habilidadePaulista?.trim() || md.habilidade || '',
              recursosSugeridos: cur.recursosSugeridos?.trim() || mdRecursosSummary,
              livroEstudanteRef: cur.livroEstudanteRef?.trim() || mdBookRef,
              materialDigital: md,
            };
          } else {
            const newLesson: PrioritizedCurriculumLesson = {
              numero: targetNumKey,
              titulo: row.titulo,
              conteudo:
                md.conteudosSlide.length > 0 ? md.conteudosSlide.join(' ') : row.titulo,
              objetivos: md.objetivosSlide.join(' '),
              habilidadePaulista: md.habilidade || '',
              cobrancaSaresp: false,
              descritorSaresp: '',
              cobrancaSaeb: false,
              descritorSaeb: '',
              cobrancaProvaPaulista: false,
              descritorProvaPaulista: '',
              recursosSugeridos: mdRecursosSummary,
              livroEstudanteRef: mdBookRef,
              materialDigital: md,
            };
            aulas.push(newLesson);
          }

          if (row.titulo.trim()) temasSet.add(row.titulo.trim());
          totalLessonsLinked++;
        }

        aulas.sort((a, b) =>
          (a.numero || '').localeCompare(b.numero || '', 'pt-BR', { numeric: true })
        );

        const savedEntry: PrioritizedCurriculumEntry = {
          ...baseEntry,
          aulas,
          temasBimestre: Array.from(temasSet),
          publicadoPor: currentUser.name,
          atualizadoEm: now,
        };

        await planningFirestoreService.saveCurriculum(schoolId, savedEntry);
        if (existingGuide) updatedGuides++;
        else createdGuides++;

        setQueueProgress(
          buildProgressSnapshot({
            phase: 'publishing',
            current: gIdx + 1,
            total: groupedPreview.length,
            currentLabel: `Publicado: ${groupLabel}`,
            subLabel: `${gIdx + 1} de ${groupedPreview.length} bloco(s) gravado(s)`,
            startedAtMs: publishStartedAt,
          })
        );
        await yieldToMainThread();
      }

      if (totalLessonsLinked > 0) {
        registrarAuditoria(
          'VINCULOU_MATERIAL_DIGITAL',
          'curriculo_priorizado',
          `md_lote_${hintYear}`,
          `${totalLessonsLinked} aula(s) do Material Digital publicadas após Dry-Run (${updatedGuides} guia(s) atualizado(s), ${createdGuides} criado(s)) · Ano Letivo ${hintYear}`
        );
      }

      // Remove publicadas da lista local
      const publishedIds = new Set(selectedRows.map(r => r.id));
      setExtractedRows(prev => prev.filter(r => !publishedIds.has(r.id)));
      setFailedFiles([]);
      onClearTargetHint?.();

      const parts: string[] = [];
      if (updatedGuides > 0) parts.push(`${updatedGuides} guia(s) atualizado(s)`);
      if (createdGuides > 0) parts.push(`${createdGuides} novo(s) guia(s) criado(s)`);
      onSuccessMessage?.(
        `Material Digital vinculado com sucesso! ${totalLessonsLinked} aula(s) anexada(s) em ${parts.join(' e ')}. Plano de Ensino e Plano de Aula Quinzenal já puxam esses slides automaticamente.`
      );
    } catch (err: any) {
      onErrorMessage?.(err?.message || 'Erro ao salvar aulas do Material Digital na Base Curricular.');
    } finally {
      setQueueProgress(null);
      setIsPublishing(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-emerald-50 border border-emerald-200/80 text-emerald-700 flex items-center justify-center shrink-0">
            <FileArchive className="w-4 h-4" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-sm font-bold text-slate-900">
                Anexar Aulas do Material Digital (Pasta .ZIP, PowerPoint .PPTX ou PDF em lote)
              </h2>
              <InfoTooltip
                title="Enriquecimento 100% local pelo Material Digital"
                content="Envie uma pasta compactada (.zip) do bimestre (ex.: Matemática 1º Bimestre.zip), vários arquivos .pptx ou vários .pdf de aula. O sistema extrai automaticamente Para Começar, Vídeos com links, Dinâmicas Ativas, Pause e Responda, Na Prática, Encerramento, Dinâmica de Condução do Professor e Trilha de Exercícios — sem custo de IA."
              />
            </div>
            <p className="text-xs text-slate-500">
              Vincula cada aula ao Guia correspondente (ou cria um novo Guia) para gerar Planos de Ensino e Planos de Aula Quinzenais fiéis aos slides oficiais.
            </p>
          </div>
        </div>

        {targetHint && (
          <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold">
            <span>
              Alvo: {targetHint.componenteCurricular} · {targetHint.anoSerie} ({targetHint.bimestre ? BIMESTER_LABELS[targetHint.bimestre] : ''})
            </span>
            <button
              type="button"
              onClick={() => onClearTargetHint?.()}
              className="text-emerald-700 hover:text-emerald-950 cursor-pointer"
              title="Limpar alvo"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Dicas opcionais (fallback caso a capa do slide não informe série ou componente) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
            Ano Letivo
          </label>
          <input
            type="number"
            value={hintYear}
            onChange={e => setHintYear(Number(e.target.value) || activeYear)}
            className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-slate-900"
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wide mb-1">
            Bimestre (padrão se omitido)
          </label>
          <select
            value={hintBim}
            onChange={e => setHintBim(e.target.value as BimesterId)}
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
            value={hintSerie}
            onChange={e => setHintSerie(e.target.value)}
            placeholder="Auto-detectar da pasta/capa"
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
            value={hintDiscipline}
            onChange={e => setHintDiscipline(e.target.value)}
            placeholder="Auto-detectar da pasta/capa"
            className="w-full px-3 py-2 rounded-lg border border-slate-200 text-xs text-slate-900"
          />
        </div>
      </div>

      {/* Dropzone multi-arquivo / .ZIP */}
      <div
        onDragOver={e => e.preventDefault()}
        onDrop={e => {
          e.preventDefault();
          if (e.dataTransfer.files?.length && !queueProgress?.active) {
            handleFilesSelected(e.dataTransfer.files);
          }
        }}
        className="rounded-xl border-2 border-dashed border-emerald-200 hover:border-emerald-400 bg-emerald-50/40 p-5 flex flex-col sm:flex-row items-center justify-between gap-4 transition-colors"
      >
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-white border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0">
            {queueProgress?.active ? <Loader2 className="w-5 h-5 animate-spin" /> : <FolderUp className="w-5 h-5" />}
          </div>
          <div>
            <p className="text-sm font-bold text-slate-900">
              {queueProgress?.active
                ? queueProgress.currentLabel
                : 'Arraste a pasta compactada (.zip) do bimestre ou selecione vários .pptx / .pdf'}
            </p>
            <p className="text-xs text-slate-600 mt-0.5 flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1"><FileArchive className="w-3.5 h-3.5 text-emerald-700" /> Pasta .ZIP (ex: Matemática 1º Bimestre.zip)</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1"><Presentation className="w-3.5 h-3.5 text-amber-600" /> PowerPoint .PPTX (instantâneo)</span>
              <span>·</span>
              <span className="inline-flex items-center gap-1"><FileText className="w-3.5 h-3.5 text-indigo-600" /> PDFs do Material Digital</span>
            </p>
          </div>
        </div>

        <div className="shrink-0">
          <input
            ref={inputRef}
            type="file"
            multiple
            accept=".zip,.pptx,.pdf,application/zip,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation"
            onChange={e => {
              if (e.target.files?.length) handleFilesSelected(e.target.files);
            }}
            className="hidden"
          />
          <button
            type="button"
            disabled={Boolean(queueProgress?.active) || isPublishing}
            onClick={() => inputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
          >
            <Upload className="w-4 h-4" />
            <span>{queueProgress?.active ? 'Processando em lotes...' : 'Selecionar .ZIP / Aulas'}</span>
          </button>
        </div>
      </div>

      {/* Barra de Progresso Real em lotes com arquivo/slide atual, percentual e ETA */}
      {queueProgress?.active && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 font-bold text-emerald-950 min-w-0">
              <Loader2 className="w-4 h-4 animate-spin text-emerald-600 shrink-0" />
              <span className="truncate">{queueProgress.currentLabel}</span>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-800 tabular-nums">
                <Clock className="w-3.5 h-3.5" /> {queueProgress.etaLabel}
              </span>
              <span className="text-xs font-bold text-emerald-950 tabular-nums">
                {queueProgress.percent}%
              </span>
              <button
                type="button"
                onClick={() => {
                  cancelRef.current = true;
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-white border border-emerald-200 text-emerald-800 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 font-semibold cursor-pointer whitespace-nowrap"
              >
                <Square className="w-3 h-3" /> Pausar
              </button>
            </div>
          </div>
          {queueProgress.subLabel && (
            <p className="text-[11px] text-emerald-800 tabular-nums truncate">
              {queueProgress.subLabel}
            </p>
          )}
          <div className="w-full h-2.5 rounded-full bg-emerald-100 overflow-hidden">
            <div
              className="h-full bg-emerald-600 transition-all duration-200"
              style={{ width: `${queueProgress.percent}%` }}
            />
          </div>
        </div>
      )}

      {/* Erros parciais se houver */}
      {failedFiles.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 space-y-1">
          <div className="font-bold flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
            <span>{failedFiles.length} arquivo(s) não puderam ser lidos:</span>
          </div>
          <ul className="list-disc pl-5 space-y-0.5">
            {failedFiles.slice(0, 6).map((f, idx) => (
              <li key={idx}>
                <strong>{f.fileName}:</strong> {f.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* TELA DE PRÉ-VALIDAÇÃO (DRY-RUN) & REVISÃO ANTES DE GRAVAR */}
      {extractedRows.length > 0 && (
        <div className="rounded-2xl border-2 border-emerald-200 overflow-hidden bg-white">
          <div className="px-4 py-3.5 bg-emerald-50/70 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0">
                <ClipboardCheck className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900">
                  Pré-Validação do Material Digital (Dry-Run) — Conferência Antes de Gravar
                </h3>
                <p className="text-xs text-slate-600 tabular-nums">
                  {selectedRows.length} de {extractedRows.length} aula(s) selecionada(s) · Ano Letivo {hintYear} · Nenhum dado foi gravado ainda
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {(hintSerie || hintDiscipline) && (
                <button
                  type="button"
                  onClick={() =>
                    applyBulkMetadata({
                      ...(hintSerie ? { anoSerie: hintSerie } : {}),
                      ...(hintDiscipline ? { componenteCurricular: hintDiscipline } : {}),
                      bimestre: hintBim,
                    })
                  }
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer whitespace-nowrap"
                >
                  Aplicar filtros acima a todas
                </button>
              )}
            </div>
          </div>

          {/* Resumo Estruturado Dry-Run (KPIs + Matriz Série/Ano × Bimestre + Alertas em Amarelo) */}
          <div className="p-4 border-b border-slate-200 bg-slate-50/40 space-y-3.5">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <p className="text-[11px] font-semibold text-slate-500">Aulas identificadas</p>
                <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                  {dryRunSummary.totalAulas}
                </p>
                <p className="text-[11px] text-slate-500 tabular-nums">
                  em {dryRunSummary.totalEntries} grupo(s) · {dryRunSummary.totalHabilidades} habilidade(s)
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <p className="text-[11px] font-semibold text-slate-500">Dinâmicas ativas</p>
                <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                  {dryRunSummary.totalDinamicasAtivas}
                </p>
                <p className="text-[11px] text-slate-500">técnicas identificadas nos slides</p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                  <Video className="w-3.5 h-3.5 text-rose-600" /> Links do YouTube
                </p>
                <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                  {dryRunSummary.totalYoutubeLinks}
                </p>
                <p className="text-[11px] text-slate-500 tabular-nums">
                  {dryRunSummary.totalVideoLinks} vídeo(s) vinculados
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3">
                <p className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
                  <BookOpen className="w-3.5 h-3.5 text-emerald-700" /> Orientações de condução
                </p>
                <p className="text-xl font-bold text-slate-900 tabular-nums mt-0.5">
                  {dryRunSummary.totalConducaoOrientacoes}
                </p>
                <p className="text-[11px] text-slate-500">blocos &quot;Para professores&quot; / notas</p>
              </div>
            </div>

            {dryRunSummary.seriesRows.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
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
                      <th className="px-3 py-2 text-right">Vínculo na Base</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {dryRunSummary.seriesRows.map(sRow => (
                      <tr key={sRow.anoSerie}>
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
                                <span className="text-slate-300">—</span>
                              )}
                            </td>
                          );
                        })}
                        <td className="px-3 py-2 text-right font-bold text-slate-900 tabular-nums">
                          {sRow.totalAulas}
                        </td>
                        <td className="px-3 py-2 text-right text-[11px] font-semibold">
                          {sRow.matchedGuidesCount > 0 && sRow.unlinkedGuidesCount === 0 ? (
                            <span className="text-emerald-700">Vinculado a Guia existente</span>
                          ) : sRow.matchedGuidesCount > 0 ? (
                            <span className="text-amber-800">
                              {sRow.matchedGuidesCount} vinculado(s) · {sRow.unlinkedGuidesCount} novo(s)
                            </span>
                          ) : (
                            <span className="text-indigo-700">Criará novo Guia</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {dryRunSummary.warnings.length > 0 ? (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-1.5">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  <span>
                    Alertas de Pré-Validação ({dryRunSummary.warnings.length}) — confira antes de confirmar a publicação:
                  </span>
                </div>
                <ul className="list-disc pl-5 space-y-1 text-amber-900 max-h-36 overflow-y-auto">
                  {dryRunSummary.warnings.map(w => (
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
                  Todas as aulas extraídas estão vinculadas com metadados completos e prontas para publicação.
                </span>
              </div>
            )}
          </div>

          <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center gap-2 text-[11px] font-bold text-slate-600 uppercase tracking-wide">
            <Layers className="w-3.5 h-3.5 text-emerald-600" />
            <span>Detalhamento editável das aulas extraídas ({selectedRows.length}/{extractedRows.length})</span>
          </div>

          <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
            {extractedRows.map(row => {
              const md = row.lessonData;
              return (
                <div key={row.id} className="p-3 bg-white hover:bg-slate-50/50 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="checkbox"
                      checked={row.selected}
                      onChange={e => updateRow(row.id, { selected: e.target.checked })}
                      className="rounded border-slate-300 text-emerald-600"
                    />
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold uppercase">
                      {row.sourceExt}
                    </span>
                    <input
                      type="text"
                      value={row.aulaNumero}
                      onChange={e => updateRow(row.id, { aulaNumero: e.target.value })}
                      placeholder="01"
                      title="Número da Aula"
                      className="w-12 px-2 py-1 rounded-md border border-slate-200 text-xs font-bold text-center text-slate-900 tabular-nums"
                    />
                    <input
                      type="text"
                      value={row.titulo}
                      onChange={e => updateRow(row.id, { titulo: e.target.value })}
                      placeholder="Título da aula"
                      className="flex-1 min-w-[180px] px-2.5 py-1 rounded-md border border-slate-200 text-xs font-semibold text-slate-900"
                    />
                    <input
                      type="text"
                      list="curriculum-disciplines-list"
                      value={row.componenteCurricular}
                      onChange={e => updateRow(row.id, { componenteCurricular: e.target.value })}
                      placeholder="Componente"
                      className={`w-36 px-2 py-1 rounded-md border text-xs ${
                        row.componenteCurricular.trim()
                          ? 'border-slate-200 text-slate-800'
                          : 'border-amber-400 bg-amber-50 text-amber-900'
                      }`}
                    />
                    <input
                      type="text"
                      list="curriculum-series-list"
                      value={row.anoSerie}
                      onChange={e => updateRow(row.id, { anoSerie: e.target.value })}
                      placeholder="Ano/Série"
                      className={`w-28 px-2 py-1 rounded-md border text-xs ${
                        row.anoSerie.trim()
                          ? 'border-slate-200 text-slate-800'
                          : 'border-amber-400 bg-amber-50 text-amber-900'
                      }`}
                    />
                    <select
                      value={row.bimestre}
                      onChange={e => updateRow(row.id, { bimestre: e.target.value as BimesterId })}
                      className="px-2 py-1 rounded-md border border-slate-200 text-xs font-semibold text-slate-800 bg-white"
                    >
                      {(['1B', '2B', '3B', '4B'] as BimesterId[]).map(b => (
                        <option key={b} value={b}>{b}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => removeRow(row.id)}
                      className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                      title="Remover da fila"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Resumo do que foi extraído dos slides */}
                  <div className="pl-6 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                    <span className="text-slate-400 truncate max-w-[240px]" title={md.arquivoOrigem}>
                      {row.fileName} ({md.totalSlides || 0} slides)
                    </span>
                    {md.habilidade && (
                      <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-100 font-semibold">
                        Habilidade
                      </span>
                    )}
                    {md.videos.length > 0 && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-100 font-semibold">
                        <Video className="w-3 h-3" /> {md.videos.length} vídeo(s)
                      </span>
                    )}
                    {md.tecnicasAtivas.length > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200/70 font-semibold">
                        {md.tecnicasAtivas.slice(0, 2).join(' · ')}
                      </span>
                    )}
                    {md.naPratica && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-100 font-semibold">
                        Na Prática
                      </span>
                    )}
                    {md.conducaoProfessor.length > 0 && (
                      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                        <BookOpen className="w-3 h-3" /> {md.conducaoProfessor.length} condução prof.
                      </span>
                    )}
                    {md.trilhaExercicios && (
                      <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-100 font-semibold">
                        Trilha
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="px-4 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              disabled={isPublishing}
              onClick={handleDiscardImport}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300 disabled:opacity-50 text-xs font-bold text-slate-700 cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Cancelar / Descartar Importação</span>
            </button>
            <button
              type="button"
              disabled={selectedRows.length === 0 || isPublishing || dryRunSummary.hasBlockingMissingMeta}
              onClick={handlePublishMaterialDigital}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
            >
              {isPublishing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
              <span>Confirmar e Publicar na Base Curricular ({selectedRows.length})</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
