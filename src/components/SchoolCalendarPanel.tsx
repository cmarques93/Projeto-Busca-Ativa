import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Calendar,
  Plus,
  Save,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Upload,
  FileText,
  FileDown,
  FileSpreadsheet,
  X,
  Loader2
} from 'lucide-react';
import {
  School,
  SchoolBimester,
  SchoolCalendarConfig,
  SchoolCalendarEvent,
  SchoolCalendarEventType,
  UserSession
} from '../types';
import { storageService } from '../data/storageService';
import { firestoreService } from '../lib/firestoreService';
import {
  getActiveAcademicYear,
  isAcademicYearArchived,
  normalizeAcademicYear,
} from '../lib/academicYearState';
import { DEMO_SCHOOL_ID, isDemoModeActive } from '../lib/demoSimulationStore';
import {
  getCalendarMetricsSummary
} from '../utils/calendarUtils';
import { getLocalTodayStr } from '../utils/reportCalculator';
import { exportSchoolCalendarExcel, exportSchoolCalendarPdf } from '../utils/timetablePdfUtils';
import { extractSchoolCalendarFromPdfInBrowser } from '../utils/browserPdfEngine';
import { InfoTooltip } from './InfoTooltip';
import { AcademicYearSelector } from './AcademicYearSelector';

interface SchoolCalendarPanelProps {
  currentUser: UserSession;
  canEdit: boolean;
  activeAcademicYear?: number;
  school?: School | null;
  onChangeAcademicYear?: (year: number) => void;
  onSaved?: () => void;
}

export const SchoolCalendarPanel: React.FC<SchoolCalendarPanelProps> = ({
  currentUser,
  canEdit: rawCanEdit,
  activeAcademicYear,
  school,
  onChangeAcademicYear,
  onSaved,
}) => {
  const effectiveSchool = school || storageService.getActiveSchool(currentUser.schoolId);
  const [selectedYear, setSelectedYear] = useState<number>(() =>
    normalizeAcademicYear(activeAcademicYear ?? getActiveAcademicYear())
  );
  const canEdit = rawCanEdit && !isAcademicYearArchived(effectiveSchool, selectedYear);
  const [calendarConfig, setCalendarConfig] = useState<SchoolCalendarConfig>(() =>
    storageService.getSchoolCalendar(
      isDemoModeActive() ? DEMO_SCHOOL_ID : effectiveSchool?.id,
      normalizeAcademicYear(activeAcademicYear ?? getActiveAcademicYear())
    )
  );
  const [newCalEventDate, setNewCalEventDate] = useState<string>(
    () => getLocalTodayStr()
  );
  const [newCalEventEndDate, setNewCalEventEndDate] = useState<string>('');
  const [newCalEventTitle, setNewCalEventTitle] = useState<string>('');
  const [newCalEventType, setNewCalEventType] = useState<SchoolCalendarEventType>('feriado');
  const [newCalEventEquivalentWeekday, setNewCalEventEquivalentWeekday] = useState<string>('');
  const [isSavingCalendar, setIsSavingCalendar] = useState(false);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  // Importação de Calendário SED via PDF (5.8)
  const [showSedImportModal, setShowSedImportModal] = useState(false);
  const [sedFileName, setSedFileName] = useState<string>('');
  const [isParsingSedPdf, setIsParsingSedPdf] = useState(false);
  const [sedImportError, setSedImportError] = useState<string | null>(null);
  const [sedPreview, setSedPreview] = useState<{
    year: number;
    bimesters: SchoolBimester[];
    events: SchoolCalendarEvent[];
    warnings: string[];
  } | null>(null);
  const [selectedSedEventIds, setSelectedSedEventIds] = useState<Record<string, boolean>>({});
  const [applySedBimesters, setApplySedBimesters] = useState<boolean>(true);
  const [sedImportMode, setSedImportMode] = useState<'mesclar' | 'substituir'>('mesclar');

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4000);
  };

  // Sincroniza selectedYear quando a chave global de ano letivo mudar
  useEffect(() => {
    if (activeAcademicYear !== undefined) {
      setSelectedYear(normalizeAcademicYear(activeAcademicYear));
    }
  }, [activeAcademicYear]);

  useEffect(() => {
    let cancelled = false;
    const targetYear = normalizeAcademicYear(selectedYear);

    if (isDemoModeActive()) {
      const demoCal = storageService.getSchoolCalendar(DEMO_SCHOOL_ID, targetYear);
      setCalendarConfig(demoCal);
      return;
    }

    const sId = effectiveSchool?.id || storageService.getActiveSchoolId();
    // Carrega primeiro o calendário já salvo para o ano selecionado (ou cria padrão apenas se inexistente)
    const localCal = storageService.getSchoolCalendar(sId, targetYear);
    setCalendarConfig(localCal);

    firestoreService
      .getSchoolCalendar(sId, targetYear)
      .then(cloudCal => {
        if (cancelled) return;
        if (cloudCal && Array.isArray(cloudCal.bimesters)) {
          const normalized: SchoolCalendarConfig = {
            ...cloudCal,
            schoolId: sId,
            year: cloudCal.year || targetYear,
          };
          storageService.setSchoolCalendar(normalized, sId, targetYear);
          setCalendarConfig(normalized);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [selectedYear, effectiveSchool?.id]);

  const calendarSummary = useMemo(
    () => getCalendarMetricsSummary(calendarConfig),
    [calendarConfig]
  );

  const handleUpdateBimesterDate = (
    bimesterId: SchoolBimester['id'],
    field: 'startDate' | 'endDate',
    value: string
  ) => {
    setCalendarConfig(prev => ({
      ...prev,
      bimesters: prev.bimesters.map(b =>
        b.id === bimesterId ? { ...b, [field]: value } : b
      ),
    }));
  };

  const handleAddCalendarEvent = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCalEventDate || !newCalEventTitle.trim()) {
      showToast('Informe a data e a descrição do evento no calendário.', 'error');
      return;
    }
    const countsAsSchoolDay =
      newCalEventType === 'sabado_letivo' ||
      newCalEventType === 'reposicao' ||
      newCalEventType === 'conselho_classe';
    const parsedEqDay =
      (newCalEventType === 'sabado_letivo' || newCalEventType === 'reposicao') &&
      newCalEventEquivalentWeekday
        ? Number(newCalEventEquivalentWeekday)
        : undefined;
    const newEvt: SchoolCalendarEvent = {
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      date: newCalEventDate,
      endDate:
        newCalEventEndDate && newCalEventEndDate >= newCalEventDate
          ? newCalEventEndDate
          : undefined,
      title: newCalEventTitle.trim(),
      type: newCalEventType,
      countsAsSchoolDay,
      ...(parsedEqDay && parsedEqDay >= 1 && parsedEqDay <= 5
        ? { equivalentWeekday: parsedEqDay }
        : {}),
    };
    setCalendarConfig(prev => ({
      ...prev,
      events: [...(prev.events || []), newEvt].sort((a, b) =>
        a.date.localeCompare(b.date)
      ),
    }));
    setNewCalEventTitle('');
    setNewCalEventEndDate('');
    setNewCalEventEquivalentWeekday('');
    showToast(
      'Evento adicionado ao rascunho. Clique em "Salvar Calendário e Recalcular Métricas" para confirmar.'
    );
  };

  const handleRemoveCalendarEvent = (eventId: string) => {
    setCalendarConfig(prev => ({
      ...prev,
      events: (prev.events || []).filter(ev => ev.id !== eventId),
    }));
  };

  const handleSaveCalendar = async () => {
    if (!canEdit) {
      showToast('Este ano letivo está em modo somente consulta.', 'error');
      return;
    }
    setIsSavingCalendar(true);
    try {
      const targetYear = normalizeAcademicYear(selectedYear);
      const sId = isDemoModeActive()
        ? DEMO_SCHOOL_ID
        : effectiveSchool?.id || storageService.getActiveSchoolId();
      const payload: SchoolCalendarConfig = {
        ...calendarConfig,
        schoolId: sId,
        year: targetYear,
        updatedBy: currentUser.name,
      };
      const saved = storageService.saveSchoolCalendar(payload, sId, targetYear);
      setCalendarConfig(saved);
      showToast(
        `Calendário Escolar ${targetYear} salvo e métricas de frequência recalculadas com base nos dias letivos!`
      );
      onSaved?.();
    } catch (err: any) {
      showToast(
        'Erro ao salvar calendário: ' + (err?.message || 'Erro desconhecido'),
        'error'
      );
    } finally {
      setIsSavingCalendar(false);
    }
  };

  const handleSelectSedPdfFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setSedImportError('Selecione um arquivo PDF válido (.pdf) do calendário da SED.');
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      setSedImportError('O arquivo PDF excede o limite de 15 MB.');
      return;
    }

    setSedFileName(file.name);
    setSedImportError(null);
    setSedPreview(null);
    setIsParsingSedPdf(true);

    try {
      let events: SchoolCalendarEvent[] = [];
      let bimesters: SchoolBimester[] = [];
      let warnings: string[] = [];
      let parsedYear: number = calendarConfig.year;
      let serverFailed = false;
      let serverErrorMessage = '';

      try {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('Falha ao ler o arquivo PDF selecionado.'));
          reader.readAsDataURL(file);
        });

        const resp = await fetch('/api/calendar/import-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fileBase64: base64,
            fileName: file.name,
            targetYear: calendarConfig.year,
          }),
        });

        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          serverFailed = true;
          serverErrorMessage = data?.error || 'Serviço remoto indisponível para leitura de PDF.';
        } else {
          events = Array.isArray(data.events) ? data.events : [];
          bimesters = Array.isArray(data.bimesters) ? data.bimesters : [];
          warnings = Array.isArray(data.warnings) ? data.warnings : [];
          parsedYear = Number(data.year) || calendarConfig.year;
        }
      } catch (serverErr: any) {
        serverFailed = true;
        serverErrorMessage = serverErr?.message || 'Falha de rede ao consultar o leitor de PDF.';
      }

      // Fallback automático via PDF.js local no navegador quando a API falhar ou retornar vazio
      if (serverFailed || (events.length === 0 && bimesters.length === 0)) {
        try {
          const localResult = await extractSchoolCalendarFromPdfInBrowser(file, calendarConfig.year);
          if (localResult.events.length > 0 || localResult.bimesters.length > 0) {
            events = localResult.events;
            bimesters = localResult.bimesters;
            parsedYear = localResult.year || calendarConfig.year;
            warnings = [
              ...(serverFailed
                ? ['Leitura realizada localmente via PDF.js no navegador (API indisponível).']
                : []),
              ...localResult.warnings,
            ];
          } else if (serverFailed && serverErrorMessage) {
            warnings = [...localResult.warnings];
          }
        } catch (localErr: any) {
          if (serverFailed) {
            throw new Error(
              localErr?.message ||
                serverErrorMessage ||
                'Não foi possível ler o PDF do calendário SED.'
            );
          }
        }
      }

      if (events.length === 0 && bimesters.length === 0) {
        setSedImportError(
          'Nenhuma data ou bimestre pôde ser extraído deste PDF. Verifique se o documento contém o calendário legível da SED.'
        );
        return;
      }

      const initialChecks: Record<string, boolean> = {};
      events.forEach(ev => {
        initialChecks[ev.id] = true;
      });
      setSelectedSedEventIds(initialChecks);
      setApplySedBimesters(bimesters.length > 0);
      setSedPreview({
        year: parsedYear,
        bimesters,
        events,
        warnings,
      });
    } catch (err: any) {
      setSedImportError(err?.message || 'Erro ao interpretar o PDF do calendário da SED.');
    } finally {
      setIsParsingSedPdf(false);
    }
  };

  const handleConfirmSedImport = () => {
    if (!sedPreview) return;
    const chosenEvents = sedPreview.events.filter(ev => selectedSedEventIds[ev.id]);

    setCalendarConfig(prev => {
      const nextBimesters =
        applySedBimesters && sedPreview.bimesters.length > 0
          ? prev.bimesters.map(existing => {
              const found = sedPreview.bimesters.find(b => b.id === existing.id);
              return found
                ? { ...existing, startDate: found.startDate, endDate: found.endDate }
                : existing;
            })
          : prev.bimesters;

      let nextEvents: SchoolCalendarEvent[];
      if (sedImportMode === 'substituir') {
        nextEvents = [...chosenEvents];
      } else {
        const existingKeys = new Set(
          (prev.events || []).map(ev => `${ev.date}|${ev.endDate || ''}|${ev.title.trim().toLowerCase()}`)
        );
        const dedupedNew = chosenEvents.filter(
          ev => !existingKeys.has(`${ev.date}|${ev.endDate || ''}|${ev.title.trim().toLowerCase()}`)
        );
        nextEvents = [...(prev.events || []), ...dedupedNew];
      }

      nextEvents.sort((a, b) => a.date.localeCompare(b.date));

      return {
        ...prev,
        year: normalizeAcademicYear(selectedYear),
        bimesters: nextBimesters,
        events: nextEvents,
      };
    });

    setShowSedImportModal(false);
    setSedPreview(null);
    setSedFileName('');
    showToast(
      `Calendário SED importado (${chosenEvents.length} evento(s)). Clique em "Salvar Calendário e Recalcular Métricas" para gravar na nuvem.`
    );
  };

  return (
    <div className="space-y-5">
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-xl shadow-xl text-white text-xs sm:text-sm font-semibold flex items-center gap-2 ${
            toast.type === 'success' ? 'bg-emerald-600' : 'bg-rose-600'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Resumo dos Dias Letivos e Bimestre Atual */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
              <Calendar className="w-5 h-5 text-indigo-600" />
              <span>Calendário Escolar Letivo ({calendarConfig.year})</span>
            </h3>
            <InfoTooltip
              title={`Calendário Letivo (${calendarConfig.year})`}
              content="Configure início e fim dos bimestres, férias, recessos, feriados e sábados letivos, ou importe diretamente o PDF oficial da SED. Todas as métricas de frequência consideram este calendário."
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const schoolName =
                  storageService.getActiveSchool()?.name || 'Unidade Escolar';
                exportSchoolCalendarPdf(calendarConfig, schoolName);
              }}
              className="px-3 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold rounded-lg flex items-center gap-1.5 cursor-pointer"
              title="Exportar Calendário Letivo em PDF"
            >
              <FileDown className="w-3.5 h-3.5 text-rose-600" />
              <span>PDF</span>
            </button>

            <button
              type="button"
              onClick={() => {
                const schoolName =
                  storageService.getActiveSchool()?.name || 'Unidade Escolar';
                exportSchoolCalendarExcel(calendarConfig, schoolName);
              }}
              className="px-3 py-2 bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-700 text-xs font-bold rounded-lg flex items-center gap-1.5 cursor-pointer"
              title="Exportar Calendário Letivo em Excel (.xlsx)"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
              <span>Excel</span>
            </button>

            <AcademicYearSelector
              activeYear={selectedYear}
              onChangeYear={y => {
                const normalized = normalizeAcademicYear(y);
                setSelectedYear(normalized);
                onChangeAcademicYear?.(normalized);
              }}
              school={effectiveSchool}
              currentUser={currentUser}
              theme="light"
              compact
              label="Ano Letivo"
            />

            {canEdit && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setSedImportError(null);
                    setSedPreview(null);
                    setSedFileName('');
                    setShowSedImportModal(true);
                  }}
                  className="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg shadow-xs flex items-center gap-1.5 cursor-pointer"
                  title="Importar datas, feriados, recessos e bimestres a partir do PDF oficial da SED"
                >
                  <Upload className="w-4 h-4" />
                  <span>Importar PDF (SED)</span>
                </button>

                <button
                  type="button"
                  onClick={handleSaveCalendar}
                  disabled={isSavingCalendar}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shadow-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-4 h-4" />
                  <span>
                    {isSavingCalendar
                      ? 'Salvando...'
                      : 'Salvar Calendário e Recalcular Métricas'}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* KPIs do Calendário */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-3.5">
            <span className="text-[11px] font-bold text-emerald-800 uppercase">
              Dias Letivos no Ano
            </span>
            <div className="text-2xl font-black text-emerald-950 mt-0.5">
              {calendarSummary.totalPlannedSchoolDays}
            </div>
            <span
              className={`text-[10px] font-bold mt-1 inline-block px-2 py-0.5 rounded-full ${
                calendarSummary.totalPlannedSchoolDays >= 200
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-amber-100 text-amber-800'
              }`}
            >
              {calendarSummary.totalPlannedSchoolDays >= 200
                ? 'Atende mínimo LDB (200d)'
                : 'Abaixo de 200 dias letivos'}
            </span>
          </div>

          <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-3.5">
            <span className="text-[11px] font-bold text-indigo-800 uppercase">
              Dias Letivos Transcorridos
            </span>
            <div className="text-2xl font-black text-indigo-950 mt-0.5">
              {calendarSummary.elapsedSchoolDays}
            </div>
            <span className="text-[10px] text-indigo-700 font-medium block mt-1">
              Base ativa para taxa de frequência (%)
            </span>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5">
            <span className="text-[11px] font-bold text-slate-600 uppercase">
              Bimestre Atual / Hoje
            </span>
            <div className="text-sm font-black text-slate-900 mt-1">
              {calendarSummary.currentBimester?.name || 'Fora de Bimestre'}
            </div>
            <span className="text-[10px] text-slate-500 block mt-0.5">
              Hoje: {calendarSummary.todayStatus.reason}
            </span>
          </div>

          <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-3.5">
            <span className="text-[11px] font-bold text-amber-800 uppercase">
              Feriados / Recessos / Sáb. Letivos
            </span>
            <div className="text-sm font-black text-amber-950 mt-1">
              {calendarSummary.holidaysAndRecessesCount} bloqueios •{' '}
              {calendarSummary.saturdaySchoolDaysCount} sáb. letivos
            </div>
            <span className="text-[10px] text-amber-700 block mt-0.5">
              Eventos cadastrados no calendário
            </span>
          </div>
        </div>

        {/* Configuração dos 4 Bimestres */}
        <div className="pt-2">
          <h4 className="text-xs font-extrabold text-slate-700 uppercase tracking-wider mb-3">
            Início e Fim dos Bimestres
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {calendarConfig.bimesters.map(bim => {
              const bimStat = calendarSummary.bimestersSummary.find(
                b => b.id === bim.id
              );
              return (
                <div
                  key={bim.id}
                  className={`p-3.5 rounded-xl border space-y-2.5 ${
                    bimStat?.isCurrent
                      ? 'bg-emerald-50/60 border-emerald-300'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-slate-900">
                      {bim.name}
                    </span>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white border border-slate-200 text-slate-700">
                      {bimStat?.totalSchoolDays || 0} dias letivos
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 block">
                        Data de Início
                      </label>
                      <input
                        type="date"
                        disabled={!canEdit}
                        value={bim.startDate}
                        onChange={e =>
                          handleUpdateBimesterDate(bim.id, 'startDate', e.target.value)
                        }
                        className="w-full text-xs px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-semibold text-slate-800"
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-bold text-slate-500 block">
                        Data de Término
                      </label>
                      <input
                        type="date"
                        disabled={!canEdit}
                        value={bim.endDate}
                        onChange={e =>
                          handleUpdateBimesterDate(bim.id, 'endDate', e.target.value)
                        }
                        className="w-full text-xs px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg font-semibold text-slate-800"
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Cadastro e Lista de Feriados, Recessos, Férias e Sábados Letivos */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {canEdit && (
          <form
            onSubmit={handleAddCalendarEvent}
            className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3.5 h-fit"
          >
            <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Plus className="w-4 h-4 text-indigo-600" />
              <span>Adicionar Data ao Calendário</span>
            </h4>

            <div>
              <label className="text-[11px] font-bold text-slate-600 block mb-1">
                Tipo de Registro
              </label>
              <select
                value={newCalEventType}
                onChange={e =>
                  setNewCalEventType(e.target.value as SchoolCalendarEventType)
                }
                className="w-full text-xs px-3 py-2 border border-slate-200 rounded-lg bg-slate-50 font-semibold text-slate-800"
              >
                <option value="feriado">Feriado (Não Letivo)</option>
                <option value="recesso">Recesso Escolar (Não Letivo)</option>
                <option value="ferias">Férias Escolares (Não Letivo)</option>
                <option value="sabado_letivo">
                  Sábado Letivo (Conta como Dia Letivo)
                </option>
                <option value="reposicao">
                  Reposição de Aula (Conta como Dia Letivo)
                </option>
                <option value="conselho_classe">Conselho de Classe</option>
                <option value="reuniao_pedagogica">Reunião Pedagógica</option>
              </select>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">
                  Data Início *
                </label>
                <input
                  type="date"
                  required
                  value={newCalEventDate}
                  onChange={e => setNewCalEventDate(e.target.value)}
                  className="w-full text-xs px-2.5 py-2 border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">
                  Data Fim (Opcional)
                </label>
                <input
                  type="date"
                  value={newCalEventEndDate}
                  min={newCalEventDate}
                  onChange={e => setNewCalEventEndDate(e.target.value)}
                  className="w-full text-xs px-2.5 py-2 border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            {(newCalEventType === 'sabado_letivo' || newCalEventType === 'reposicao') && (
              <div>
                <label className="text-[11px] font-bold text-slate-600 block mb-1">
                  Horário Equivalente da Grade (Opcional)
                </label>
                <select
                  value={newCalEventEquivalentWeekday}
                  onChange={e => setNewCalEventEquivalentWeekday(e.target.value)}
                  className="w-full text-xs px-3 py-2 border border-indigo-200 rounded-lg bg-indigo-50/50 font-semibold text-indigo-950"
                >
                  <option value="">Não vinculado / Evento especial</option>
                  <option value="1">Equivalente à Segunda-feira</option>
                  <option value="2">Equivalente à Terça-feira</option>
                  <option value="3">Equivalente à Quarta-feira</option>
                  <option value="4">Equivalente à Quinta-feira</option>
                  <option value="5">Equivalente à Sexta-feira</option>
                </select>
              </div>
            )}

            <div>
              <label className="text-[11px] font-bold text-slate-600 block mb-1">
                Descrição / Nome *
              </label>
              <input
                type="text"
                required
                value={newCalEventTitle}
                onChange={e => setNewCalEventTitle(e.target.value)}
                placeholder="Ex: Feriado Municipal, Férias de Julho, Sábado Letivo..."
                className="w-full text-xs px-3 py-2 border border-slate-200 rounded-lg"
              />
            </div>

            <button
              type="submit"
              className="w-full py-2.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer"
            >
              Adicionar ao Calendário
            </button>
          </form>
        )}

        <div
          className={`${
            canEdit ? 'lg:col-span-2' : 'lg:col-span-3'
          } bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden`}
        >
          <div className="px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <h4 className="text-xs font-extrabold text-slate-700 uppercase tracking-wider">
              Feriados, Recessos, Férias e Dias Especiais ({(calendarConfig.events || []).length})
            </h4>
          </div>
          {(calendarConfig.events || []).length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              Nenhum feriado, recesso ou sábado letivo cadastrado para este ano.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[440px] overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 text-[10px] uppercase font-bold sticky top-0">
                  <tr>
                    <th className="py-2.5 px-4">Data / Período</th>
                    <th className="py-2.5 px-3">Descrição</th>
                    <th className="py-2.5 px-3">Classificação</th>
                    <th className="py-2.5 px-3">Impacto nas Métricas</th>
                    {canEdit && <th className="py-2.5 px-4 text-right">Ação</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {(calendarConfig.events || []).map(ev => {
                    const fmt = (d: string) => d.split('-').reverse().join('/');
                    const counts =
                      ev.type === 'sabado_letivo' ||
                      ev.type === 'reposicao' ||
                      ev.countsAsSchoolDay === true;
                    const labelMap: Record<SchoolCalendarEventType, string> = {
                      feriado: 'Feriado',
                      recesso: 'Recesso Escolar',
                      ferias: 'Férias Escolares',
                      sabado_letivo: 'Sábado Letivo',
                      reposicao: 'Reposição de Aula',
                      conselho_classe: 'Conselho de Classe',
                      reuniao_pedagogica: 'Reunião Pedagógica',
                    };
                    return (
                      <tr key={ev.id} className="hover:bg-slate-50">
                        <td className="py-2.5 px-4 font-mono font-bold text-slate-800 whitespace-nowrap">
                          {fmt(ev.date)}
                          {ev.endDate && ev.endDate !== ev.date
                            ? ` a ${fmt(ev.endDate)}`
                            : ''}
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-slate-900">
                          {ev.title}
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                              counts
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : 'bg-rose-50 text-rose-800 border-rose-200'
                            }`}
                          >
                            {labelMap[ev.type] || ev.type}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-[11px] text-slate-600">
                          {counts
                            ? 'Soma como dia letivo'
                            : 'Dia não letivo (descontado)'}
                        </td>
                        {canEdit && (
                          <td className="py-2.5 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => handleRemoveCalendarEvent(ev.id)}
                              className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-md cursor-pointer"
                              title="Remover evento do calendário"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      {/* MODAL DE IMPORTAÇÃO DE CALENDÁRIO DA SED VIA PDF */}
      {showSedImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[88vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <FileText className="w-5 h-5 text-emerald-400" />
                <div>
                  <h3 className="text-sm font-black">
                    Importar Calendário Letivo da SED (PDF)
                  </h3>
                  <p className="text-[11px] text-slate-300">
                    Envie o PDF do calendário escolar oficial da SED para extrair bimestres, feriados, recessos e sábados letivos.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowSedImportModal(false)}
                className="p-1.5 rounded-lg hover:bg-white/10 text-slate-300 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 overflow-y-auto space-y-4 flex-1">
              {/* Área de Upload */}
              <label className="block border-2 border-dashed border-indigo-300 bg-indigo-50/40 hover:bg-indigo-50/70 rounded-2xl p-6 text-center cursor-pointer transition-colors">
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  disabled={isParsingSedPdf}
                  onChange={handleSelectSedPdfFile}
                  className="hidden"
                />
                {isParsingSedPdf ? (
                  <div className="space-y-2">
                    <Loader2 className="w-8 h-8 text-indigo-600 animate-spin mx-auto" />
                    <p className="text-xs font-black text-indigo-950">
                      Lendo calendário PDF da SED ({sedFileName})...
                    </p>
                    <p className="text-[11px] text-indigo-700">
                      Extraindo bimestres, feriados, recessos, férias e sábados letivos. Aguarde alguns segundos.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <Upload className="w-8 h-8 text-indigo-600 mx-auto" />
                    <p className="text-xs font-black text-slate-900">
                      {sedFileName
                        ? `Arquivo selecionado: ${sedFileName} (clique para trocar)`
                        : 'Clique aqui para selecionar o PDF do Calendário da SED'}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Formato aceito: .PDF (até 15 MB) • Você revisará todos os dados antes de aplicar.
                    </p>
                  </div>
                )}
              </label>

              {sedImportError && (
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <span>{sedImportError}</span>
                </div>
              )}

              {/* Pré-visualização dos Dados Extraídos */}
              {sedPreview && (
                <div className="space-y-4">
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950">
                    <div>
                      <strong>Extração concluída — Ano Letivo {sedPreview.year}:</strong>{' '}
                      {sedPreview.bimesters.length} bimestre(s) e {sedPreview.events.length} evento(s) identificados.
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="text-[11px] font-bold">Modo:</label>
                      <select
                        value={sedImportMode}
                        onChange={e => setSedImportMode(e.target.value as 'mesclar' | 'substituir')}
                        className="px-2 py-1 text-xs font-bold bg-white border border-emerald-300 rounded-lg"
                      >
                        <option value="mesclar">Mesclar com eventos atuais</option>
                        <option value="substituir">Substituir lista de eventos</option>
                      </select>
                    </div>
                  </div>

                  {sedPreview.warnings.length > 0 && (
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-900 space-y-1">
                      <strong className="block">Observações da leitura:</strong>
                      {sedPreview.warnings.map((w, i) => (
                        <p key={i}>• {w}</p>
                      ))}
                    </div>
                  )}

                  {sedPreview.bimesters.length > 0 && (
                    <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
                      <label className="flex items-center gap-2 text-xs font-black text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={applySedBimesters}
                          onChange={e => setApplySedBimesters(e.target.checked)}
                          className="rounded text-indigo-600"
                        />
                        <span>Atualizar datas dos Bimestres extraídos ({sedPreview.bimesters.length})</span>
                      </label>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {sedPreview.bimesters.map(b => (
                          <div
                            key={b.id}
                            className="p-2 rounded-lg bg-white border border-slate-200 text-[11px]"
                          >
                            <div className="font-black text-slate-900">{b.name}</div>
                            <div className="font-mono text-slate-600">
                              {b.startDate.split('-').reverse().join('/')} a{' '}
                              {b.endDate.split('-').reverse().join('/')}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {sedPreview.events.length > 0 && (
                    <div className="border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                        <span className="font-black text-slate-800">
                          Eventos Identificados ({Object.values(selectedSedEventIds).filter(Boolean).length}/
                          {sedPreview.events.length} selecionados)
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              const all: Record<string, boolean> = {};
                              sedPreview.events.forEach(ev => (all[ev.id] = true));
                              setSelectedSedEventIds(all);
                            }}
                            className="text-[11px] font-bold text-indigo-600 hover:underline cursor-pointer"
                          >
                            Marcar todos
                          </button>
                          <button
                            type="button"
                            onClick={() => setSelectedSedEventIds({})}
                            className="text-[11px] font-bold text-slate-500 hover:underline cursor-pointer"
                          >
                            Desmarcar todos
                          </button>
                        </div>
                      </div>
                      <div className="max-h-60 overflow-y-auto divide-y divide-slate-100">
                        {sedPreview.events.map(ev => {
                          const checked = Boolean(selectedSedEventIds[ev.id]);
                          const fmt = (d: string) => d.split('-').reverse().join('/');
                          return (
                            <label
                              key={ev.id}
                              className={`flex items-center justify-between gap-3 px-3.5 py-2 text-xs cursor-pointer hover:bg-slate-50 ${
                                checked ? 'bg-white' : 'bg-slate-50/70 opacity-60'
                              }`}
                            >
                              <div className="flex items-center gap-2.5 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setSelectedSedEventIds(prev => ({
                                      ...prev,
                                      [ev.id]: !prev[ev.id],
                                    }))
                                  }
                                  className="rounded text-indigo-600 shrink-0"
                                />
                                <span className="font-mono font-bold text-slate-700 whitespace-nowrap">
                                  {fmt(ev.date)}
                                  {ev.endDate && ev.endDate !== ev.date ? ` a ${fmt(ev.endDate)}` : ''}
                                </span>
                                <span className="font-semibold text-slate-900 truncate">{ev.title}</span>
                              </div>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${
                                  ev.countsAsSchoolDay
                                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                    : 'bg-rose-50 text-rose-800 border border-rose-200'
                                }`}
                              >
                                {ev.countsAsSchoolDay ? 'Dia Letivo' : 'Não Letivo'}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowSedImportModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!sedPreview}
                onClick={handleConfirmSedImport}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-black cursor-pointer flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Aplicar ao Calendário</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
