import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileJson,
  Loader2,
  ShieldAlert,
  Upload,
  X,
  Lock,
} from 'lucide-react';
import type { School, UserSession } from '../types';
import { DEFAULT_ACADEMIC_YEAR } from '../types';
import {
  AnnualArchiveSnapshotV1,
  BackupInspectionPreview,
  exportSchoolAnnualSnapshotJson,
  inspectBackupJsonText,
  restoreInspectedBackup,
} from '../lib/masterGovernanceService';
import { isDemoModeActive } from '../lib/demoSimulationStore';

interface AnnualSnapshotPanelProps {
  isOpen?: boolean;
  onClose?: () => void;
  embedded?: boolean;
  schools: School[];
  defaultSchoolId?: string;
  defaultAcademicYear?: number;
  currentUser: UserSession;
  onRestored?: () => void;
}

export const AnnualSnapshotPanel: React.FC<AnnualSnapshotPanelProps> = ({
  isOpen = true,
  onClose,
  embedded = false,
  schools,
  defaultSchoolId,
  defaultAcademicYear = DEFAULT_ACADEMIC_YEAR,
  currentUser,
  onRestored,
}) => {
  const isMaster =
    currentUser.role === 'super_admin' ||
    currentUser.isUniversal === true ||
    currentUser.baseRole === 'super_admin';
  const demoMode = isDemoModeActive();

  const [selectedExportSchoolId, setSelectedExportSchoolId] = useState<string>(
    defaultSchoolId || schools[0]?.id || ''
  );
  const [selectedExportYear, setSelectedExportYear] = useState<number>(defaultAcademicYear);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [lastExportSnapshot, setLastExportSnapshot] = useState<AnnualArchiveSnapshotV1 | null>(null);
  const [exportError, setExportError] = useState<string>('');

  // Estados de Restauração Segura
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [preview, setPreview] = useState<BackupInspectionPreview | null>(null);
  const [restoreTargetSchoolId, setRestoreTargetSchoolId] = useState<string>(
    defaultSchoolId || schools[0]?.id || ''
  );
  const [restoreTargetYear, setRestoreTargetYear] = useState<number>(defaultAcademicYear);
  const [confirmChecked, setConfirmChecked] = useState<boolean>(false);
  const [confirmText, setConfirmText] = useState<string>('');
  const [isRestoring, setIsRestoring] = useState<boolean>(false);
  const [restoreProgress, setRestoreProgress] = useState<string>('');
  const [restoreResultMsg, setRestoreResultMsg] = useState<string>('');
  const [restoreError, setRestoreError] = useState<string>('');

  useEffect(() => {
    if (defaultSchoolId) {
      setSelectedExportSchoolId(defaultSchoolId);
      setRestoreTargetSchoolId(defaultSchoolId);
    }
  }, [defaultSchoolId]);

  useEffect(() => {
    setSelectedExportYear(defaultAcademicYear);
    setRestoreTargetYear(defaultAcademicYear);
  }, [defaultAcademicYear]);

  if (!embedded && !isOpen) return null;

  const handleExportSnapshot = async () => {
    const targetSchool = schools.find(s => s.id === selectedExportSchoolId) || schools[0];
    if (!targetSchool) {
      setExportError('Selecione uma unidade escolar válida.');
      return;
    }
    setIsExporting(true);
    setExportError('');
    setLastExportSnapshot(null);
    try {
      const snap = await exportSchoolAnnualSnapshotJson({
        school: targetSchool,
        academicYear: selectedExportYear,
        operatorName: currentUser.name,
      });
      setLastExportSnapshot(snap);
    } catch (err: any) {
      setExportError(err?.message || 'Erro ao gerar o Arquivo Histórico Anual.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleSelectRestoreFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setRestoreError('');
    setRestoreResultMsg('');
    setConfirmChecked(false);
    setConfirmText('');

    const reader = new FileReader();
    reader.onload = () => {
      const text = typeof reader.result === 'string' ? reader.result : '';
      const inspected = inspectBackupJsonText(text, file.name);
      setPreview(inspected);
      if (inspected.valid) {
        if (inspected.originSchoolId && schools.some(s => s.id === inspected.originSchoolId)) {
          setRestoreTargetSchoolId(inspected.originSchoolId);
        }
        if (inspected.academicYear) {
          setRestoreTargetYear(inspected.academicYear);
        }
      } else {
        setRestoreError(inspected.error || 'Arquivo JSON inválido.');
      }
    };
    reader.onerror = () => {
      setRestoreError(`Não foi possível ler o arquivo "${file.name}".`);
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const canConfirmRestore =
    isMaster &&
    Boolean(preview?.valid) &&
    confirmChecked &&
    confirmText.trim().toUpperCase() === 'CONFIRMAR' &&
    !isRestoring;

  const handleExecuteRestore = async () => {
    if (!canConfirmRestore || !preview) return;
    setIsRestoring(true);
    setRestoreError('');
    setRestoreResultMsg('');
    setRestoreProgress('Iniciando restauração segura...');
    try {
      const { restoredSummary } = await restoreInspectedBackup({
        preview,
        targetSchoolId: restoreTargetSchoolId,
        targetAcademicYear: restoreTargetYear,
        operatorName: currentUser.name,
        onProgress: label => setRestoreProgress(label),
      });
      setRestoreResultMsg(
        `Restauração concluída com sucesso (${restoredSummary.join(', ') || 'dados aplicados'}).`
      );
      setPreview(null);
      setConfirmChecked(false);
      setConfirmText('');
      if (onRestored) onRestored();
    } catch (err: any) {
      setRestoreError(err?.message || 'Erro ao restaurar backup JSON.');
    } finally {
      setIsRestoring(false);
      setRestoreProgress('');
    }
  };

  const targetSchoolObj = schools.find(s => s.id === restoreTargetSchoolId);
  const schoolMismatch =
    Boolean(preview?.valid && preview.originSchoolId && restoreTargetSchoolId) &&
    preview?.originSchoolId !== restoreTargetSchoolId;

  const content = (
    <div className="space-y-6">
      {/* BLOCO 1: EXPORTAR ARQUIVO HISTÓRICO ANUAL (.json) */}
      <div className="bg-white border border-indigo-200 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Archive className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h4 className="text-sm font-extrabold text-slate-900">
                  Exportar Arquivo Histórico Anual (Snapshot JSON)
                </h4>
                {demoMode && (
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
                    Modo Simulação
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Gera um pacote completo e organizado com todos os registros da escola no ano letivo selecionado
                (turmas, alunos, chamadas, entradas e saídas, busca ativa, ocorrências, planejamentos e sínteses de conselho) —
                ideal para arquivamento definitivo antes de encerrar o ciclo 2026.
              </p>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end">
          <div className="sm:col-span-6">
            <label className="block text-[11px] font-bold uppercase text-slate-600 mb-1">
              Unidade Escolar
            </label>
            <select
              value={selectedExportSchoolId}
              onChange={e => setSelectedExportSchoolId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-800"
            >
              {schools.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} {s.codeCie ? `(CIE ${s.codeCie})` : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-[11px] font-bold uppercase text-slate-600 mb-1">
              Ano Letivo
            </label>
            <select
              value={selectedExportYear}
              onChange={e => setSelectedExportYear(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800"
            >
              <option value={2026}>2026</option>
              <option value={2027}>2027</option>
            </select>
          </div>

          <div className="sm:col-span-4">
            <button
              type="button"
              onClick={handleExportSnapshot}
              disabled={isExporting || !selectedExportSchoolId}
              className="w-full py-2 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60 shadow-xs"
            >
              {isExporting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Empacotando Snapshot...</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>Exportar Arquivo Histórico (.json)</span>
                </>
              )}
            </button>
          </div>
        </div>

        {exportError && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{exportError}</span>
          </div>
        )}

        {lastExportSnapshot && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs space-y-2">
            <div className="font-extrabold flex items-center gap-1.5 text-emerald-900">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                Snapshot {lastExportSnapshot.academicYear} de {lastExportSnapshot.schoolName} baixado com sucesso!
              </span>
            </div>
            <div className="flex flex-wrap gap-2 text-[11px]">
              <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-semibold">
                {lastExportSnapshot.summary.classes} turmas
              </span>
              <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-semibold">
                {lastExportSnapshot.summary.students} estudantes
              </span>
              <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-semibold">
                {lastExportSnapshot.summary.attendanceRecords} chamadas
              </span>
              <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-semibold">
                {lastExportSnapshot.summary.gateRecords} entradas e saídas
              </span>
              <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-semibold">
                {lastExportSnapshot.summary.ocorrencias} ocorrências
              </span>
              <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-semibold">
                {lastExportSnapshot.summary.planningDocs} planejamentos
              </span>
              <span className="px-2 py-0.5 rounded bg-white border border-emerald-200 font-semibold">
                {lastExportSnapshot.summary.synthesisSheets} sínteses conselho
              </span>
            </div>
          </div>
        )}
      </div>

      {/* BLOCO 2: RESTAURAÇÃO SEGURA DE BACKUP JSON (RESUMO PRÉVIO + CONFIRMAÇÃO MASTER) */}
      <div className="bg-white border border-amber-200 rounded-2xl p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0">
              <Upload className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-extrabold text-slate-900">
                Restaurar Backup / Arquivo Histórico JSON (Conferência Prévia)
              </h4>
              <p className="text-xs text-slate-500 mt-0.5">
                Carregue um Arquivo Histórico Anual ou backup JSON para inspecionar seu conteúdo completo antes de
                confirmar qualquer gravação no banco.
              </p>
            </div>
          </div>

          {isMaster ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleSelectRestoreFile}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={isRestoring}
                className="px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-950 border border-amber-300 font-bold text-xs flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
              >
                <FileJson className="w-4 h-4 text-amber-700" />
                <span>Selecionar Arquivo (.json)</span>
              </button>
            </>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-1 rounded-lg bg-slate-100 text-slate-600 border border-slate-200">
              <Lock className="w-3.5 h-3.5" />
              <span>Exclusivo Master Global</span>
            </span>
          )}
        </div>

        {restoreError && (
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{restoreError}</span>
          </div>
        )}

        {restoreResultMsg && (
          <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{restoreResultMsg}</span>
          </div>
        )}

        {preview?.valid && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-4">
            <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-3">
              <div>
                <div className="text-xs font-extrabold text-slate-900 flex items-center gap-2 flex-wrap">
                  <span>Resumo Prévio do Arquivo: {preview.fileName}</span>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-indigo-100 text-indigo-800">
                    {preview.formatLabel}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600 mt-1">
                  Origem: <strong>{preview.originSchoolName || preview.originSchoolId || 'Não informada'}</strong>
                  {preview.academicYear ? ` • Ano Letivo do Arquivo: ${preview.academicYear}` : ''}
                  {preview.exportedAt
                    ? ` • Exportado em: ${new Date(preview.exportedAt).toLocaleString('pt-BR')}`
                    : ''}
                  {preview.exportedBy ? ` por ${preview.exportedBy}` : ''}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setPreview(null);
                  setConfirmChecked(false);
                  setConfirmText('');
                }}
                className="text-slate-400 hover:text-slate-700 cursor-pointer"
                title="Descartar arquivo selecionado"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Grid de Contagens Encontradas no JSON */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2 text-center">
              {[
                { label: 'Turmas', value: preview.counts.classes },
                { label: 'Estudantes', value: preview.counts.students },
                { label: 'Chamadas', value: preview.counts.attendanceRecords },
                { label: 'Entradas & Saídas', value: preview.counts.gateRecords },
                { label: 'Alertas', value: preview.counts.alerts },
                { label: 'Busca Ativa', value: preview.counts.interventions },
                { label: 'Ocorrências', value: preview.counts.ocorrencias },
                { label: 'Mediações', value: preview.counts.tratativasFamilia },
                { label: 'Equipamentos', value: preview.counts.tabletsAgendamentos },
                { label: 'Planejamentos', value: preview.counts.planningDocs },
                { label: 'Conselho', value: preview.counts.synthesisSheets },
                {
                  label: 'Calend./Grade',
                  value:
                    preview.counts.hasCalendar || preview.counts.hasTimetableWorkspace ? 'Sim' : 'Não',
                },
              ].map(item => (
                <div key={item.label} className="bg-white border border-slate-200 rounded-lg p-2">
                  <div className="text-sm font-extrabold text-slate-900">{item.value}</div>
                  <div className="text-[10px] font-semibold text-slate-500">{item.label}</div>
                </div>
              ))}
            </div>

            {/* Escola e Ano Destino */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-600 mb-1">
                  Unidade Escolar Destino
                </label>
                <select
                  value={restoreTargetSchoolId}
                  onChange={e => setRestoreTargetSchoolId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800"
                >
                  {schools.map(s => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-600 mb-1">
                  Ano Letivo Destino
                </label>
                <select
                  value={restoreTargetYear}
                  onChange={e => setRestoreTargetYear(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-bold text-slate-800"
                >
                  <option value={2026}>2026</option>
                  <option value={2027}>2027</option>
                </select>
              </div>
            </div>

            {schoolMismatch && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-amber-950 text-xs font-semibold flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  Atenção: o arquivo selecionado foi exportado de{' '}
                  <strong>{preview.originSchoolName || preview.originSchoolId}</strong>, mas o destino escolhido é{' '}
                  <strong>{targetSchoolObj?.name || restoreTargetSchoolId}</strong>. Confirme se isso é intencional.
                </span>
              </div>
            )}

            {/* Confirmação Explícita do Master */}
            <div className="bg-rose-50/70 border border-rose-200 rounded-xl p-3.5 space-y-3">
              <label className="flex items-start gap-2 text-xs text-rose-950 font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmChecked}
                  onChange={e => setConfirmChecked(e.target.checked)}
                  className="mt-0.5 rounded border-rose-300 text-rose-600 focus:ring-rose-500"
                />
                <span>
                  Revisei o resumo prévio do conteúdo acima e confirmo explicitamente a gravação/mesclagem destes
                  dados na unidade <strong>{targetSchoolObj?.name || restoreTargetSchoolId}</strong> (Ano{' '}
                  <strong>{restoreTargetYear}</strong>).
                </span>
              </label>

              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <input
                  type="text"
                  value={confirmText}
                  onChange={e => setConfirmText(e.target.value)}
                  placeholder='Digite CONFIRMAR para liberar a gravação'
                  className="flex-1 px-3 py-2 rounded-lg border border-rose-300 bg-white text-xs font-bold text-slate-900 placeholder:font-normal"
                />
                <button
                  type="button"
                  disabled={!canConfirmRestore}
                  onClick={handleExecuteRestore}
                  className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-extrabold text-xs flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap"
                >
                  {isRestoring ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{restoreProgress || 'Restaurando...'}</span>
                    </>
                  ) : (
                    <>
                      <ShieldAlert className="w-4 h-4" />
                      <span>Confirmar e Gravar Restauração</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (embedded) return content;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col bg-slate-50 rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto">
        <div className="shrink-0 bg-slate-900 text-white px-4 py-3.5 sm:px-6 sm:py-4 flex items-center justify-between gap-3 border-b border-slate-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <Archive className="w-5 h-5 text-indigo-300 shrink-0" />
            <div className="min-w-0">
              <h3 className="text-sm sm:text-base font-extrabold truncate">
                Arquivo Histórico Anual &amp; Restauração Segura (.json)
              </h3>
              <p className="text-[11px] text-slate-400 truncate">
                Governança Master • Arquivamento preventivo antes do encerramento do ciclo 2026
              </p>
            </div>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer shrink-0"
              aria-label="Fechar modal"
            >
              <X className="w-5 h-5" />
            </button>
          )}
        </div>
        <div className="flex-1 overflow-y-auto p-4 sm:p-6">{content}</div>
      </div>
    </div>
  );
};
