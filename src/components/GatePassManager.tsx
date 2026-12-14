import React, { useState, useEffect } from 'react';
import {
  DoorOpen,
  ArrowRightCircle,
  ArrowLeftCircle,
  Clock,
  User,
  Plus,
  Trash2,
  Phone,
  Search,
  CheckCircle2,
  Calendar,
  AlertCircle,
  History,
  BookOpen,
  ShieldAlert,
  ShieldCheck,
  Users,
  SlidersHorizontal,
  ChevronDown
} from 'lucide-react';
import { GateRecord, GateMovementType, Student, SchoolClass } from '../types';
import { InfoTooltip } from './InfoTooltip';
import { storageService } from '../data/storageService';
import { firestoreService, isSameDay, normalizeDateStr } from '../lib/firestoreService';
import { GESTAO_ADMIN_ROLES, publishSchoolNotification } from '../lib/notificationService';
import { formatDateBR, getLocalTodayStr } from '../utils/reportCalculator';
import { getSchoolSchedulePeriods, findPeriodByTime, formatPeriodLabel, SchoolPeriod } from '../utils/scheduleUtils';
import { useAcademicYear } from '../contexts/AcademicYearContext';

interface AuthorizedGuardianEntry {
  name: string;
  relationship: string;
  phone?: string;
  isPrimary?: boolean;
}

function normalizePersonNameForMatch(raw: string): string {
  return String(raw || '')
    .replace(/\([^)]*\)/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getStudentAuthorizedGuardians(student: Student | undefined | null): AuthorizedGuardianEntry[] {
  if (!student) return [];
  const entries: AuthorizedGuardianEntry[] = [];
  const seen = new Set<string>();

  const pushEntry = (name: string, relationship: string, phone?: string, isPrimary = false) => {
    const cleanName = String(name || '').trim();
    if (!cleanName || cleanName.toLowerCase() === 'responsável' || cleanName.toLowerCase() === 'não informado') {
      return;
    }
    const key = normalizePersonNameForMatch(cleanName);
    if (!key || seen.has(key)) return;
    seen.add(key);
    entries.push({
      name: cleanName,
      relationship: String(relationship || 'Responsável Legal').trim(),
      phone: phone?.trim() || undefined,
      isPrimary,
    });
  };

  if (student.guardianName) {
    // Suporta nomes múltiplos separados por "/" ou ";" no campo principal
    const parts = student.guardianName
      .split(/\s*[\/;]\s*/)
      .map(p => p.trim())
      .filter(Boolean);
    parts.forEach((part, idx) => {
      pushEntry(
        part,
        idx === 0 ? student.guardianRelationship || 'Responsável Legal' : 'Responsável Autorizado',
        student.guardianPhone,
        idx === 0
      );
    });
  }

  if (Array.isArray(student.authorizedGuardians)) {
    student.authorizedGuardians.forEach(ag => {
      pushEntry(ag.name, ag.relationship || 'Autorizado(a)', ag.phone, false);
    });
  }

  return entries;
}

function isAccompanistAuthorized(input: string, authorizedList: AuthorizedGuardianEntry[]): boolean {
  const normInput = normalizePersonNameForMatch(input);
  if (!normInput || authorizedList.length === 0) return false;
  const inputTokens = normInput.split(' ').filter(t => t.length >= 3);

  return authorizedList.some(entry => {
    const normAuth = normalizePersonNameForMatch(entry.name);
    if (!normAuth) return false;
    if (normInput === normAuth) return true;
    if (normInput.length >= 5 && (normAuth.includes(normInput) || normInput.includes(normAuth))) {
      return true;
    }
    const authTokens = normAuth.split(' ').filter(t => t.length >= 3);
    if (inputTokens.length >= 2 && authTokens.length >= 2) {
      const matchedTokens = inputTokens.filter(t => authTokens.includes(t));
      if (matchedTokens.length >= 2) return true;
    }
    return false;
  });
}

interface GatePassManagerProps {
  students: Student[];
  classes: SchoolClass[];
  operatorName: string;
  onOpenStudentDetail?: (studentId: string) => void;
  onAttendanceSynced?: () => Promise<void> | void;
}

export const GatePassManager: React.FC<GatePassManagerProps> = ({
  students,
  classes,
  operatorName,
  onOpenStudentDetail,
  onAttendanceSynced,
}) => {
  const todayStr = getLocalTodayStr();

  const getYesterdayStr = (): string => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const getBeforeYesterdayStr = (): string => {
    const d = new Date();
    d.setDate(d.getDate() - 2);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const getDaysAgoStr = (days: number): string => {
    const d = new Date();
    d.setDate(d.getDate() - days);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const [records, setRecords] = useState<GateRecord[]>([]);
  const [dateFilterPreset, setDateFilterPreset] = useState<'hoje' | 'ontem' | '7dias' | 'todas' | 'personalizada'>('hoje');
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [selectedClassFilter, setSelectedClassFilter] = useState<string>('todas');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isFormOpen, setIsFormOpen] = useState<boolean>(false);
  const [showFilters, setShowFilters] = useState<boolean>(false);

  // Form state com Suporte a Registro Retroativo
  const [formClassFilter, setFormClassFilter] = useState<string>('todas');
  const [studentId, setStudentId] = useState<string>('');
  const [type, setType] = useState<GateMovementType>('entrada_tardia');
  const [recordDate, setRecordDate] = useState<string>(todayStr);
  const [time, setTime] = useState<string>(
    new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  );
  const schoolPeriods: SchoolPeriod[] = React.useMemo(() => getSchoolSchedulePeriods(), [isFormOpen]);
  const [selectedPeriodId, setSelectedPeriodId] = useState<string>(() => {
    const initialTime = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    return findPeriodByTime(initialTime, getSchoolSchedulePeriods())?.id || '';
  });
  const [reason, setReason] = useState<string>('');
  const [guardianOrAuthorizedPerson, setGuardianOrAuthorizedPerson] = useState<string>('');
  const [guardianPhone, setGuardianPhone] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [unauthorizedPickupConfirmed, setUnauthorizedPickupConfirmed] = useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [recordToDelete, setRecordToDelete] = useState<GateRecord | null>(null);
  const [isDeletingRecord, setIsDeletingRecord] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const selectedStudent = React.useMemo(
    () => students.find(s => s.id === studentId) || null,
    [students, studentId]
  );

  const authorizedGuardiansList = React.useMemo(
    () => getStudentAuthorizedGuardians(selectedStudent),
    [selectedStudent]
  );

  const accompanistCheck = React.useMemo(() => {
    const trimmed = guardianOrAuthorizedPerson.trim();
    if (type !== 'saida_antecipada' || !selectedStudent || !trimmed) {
      return { status: 'idle' as const };
    }
    if (authorizedGuardiansList.length === 0) {
      return { status: 'no_list' as const };
    }
    const authorized = isAccompanistAuthorized(trimmed, authorizedGuardiansList);
    return { status: authorized ? ('authorized' as const) : ('unauthorized' as const) };
  }, [type, selectedStudent, guardianOrAuthorizedPerson, authorizedGuardiansList]);

  const isUnauthorizedEarlyExit = accompanistCheck.status === 'unauthorized';

  const selectedPeriod = React.useMemo<SchoolPeriod | null>(() => {
    const found =
      schoolPeriods.find(p => p.id === selectedPeriodId) ||
      findPeriodByTime(time, schoolPeriods) ||
      schoolPeriods[0] ||
      null;
    return found;
  }, [schoolPeriods, selectedPeriodId, time]);

  const handleTimeChange = (newTime: string) => {
    setTime(newTime);
    const matched = findPeriodByTime(newTime, schoolPeriods);
    if (matched) {
      setSelectedPeriodId(matched.id);
    }
  };

  const { activeYear, isArchived } = useAcademicYear();
  const isFormRetroactive = recordDate < todayStr;
  const activeSchoolId = storageService.getActiveSchoolId();

  // Helper puro para aplicar os filtros de data e turma sobre uma lista consolidada
  const applyActiveFilters = React.useCallback(
    (
      allList: GateRecord[],
      preset: 'hoje' | 'ontem' | '7dias' | 'todas' | 'personalizada' = dateFilterPreset,
      targetDate: string = selectedDate,
      targetClass: string = selectedClassFilter
    ): GateRecord[] => {
      let filtered = [...allList];

      if (preset === '7dias') {
        const limitDate = getDaysAgoStr(7);
        filtered = filtered.filter(r => {
          const d = normalizeDateStr(r.date) || r.date || '';
          return d >= limitDate;
        });
      } else if (preset !== 'todas' && targetDate && targetDate !== 'todas') {
        filtered = filtered.filter(r => isSameDay(r.date, targetDate));
      }

      if (targetClass && targetClass !== 'todas') {
        const normCls = targetClass.trim().toLowerCase();
        filtered = filtered.filter(
          r =>
            (r.classId || '').trim().toLowerCase() === normCls ||
            (r.className || '').trim().toLowerCase() === normCls
        );
      }

      return filtered.sort((a, b) => {
        const dateA = normalizeDateStr(a.date) || a.date || '';
        const dateB = normalizeDateStr(b.date) || b.date || '';
        if (dateB !== dateA) return dateB.localeCompare(dateA);
        return (b.time || '').localeCompare(a.time || '');
      });
    },
    [dateFilterPreset, selectedDate, selectedClassFilter]
  );

  // Carrega da base persistente da escola ativa (cache local imediato + sincronização em nuvem Firestore)
  const fetchRecords = React.useCallback(async () => {
    const sId = storageService.getActiveSchoolId();

    // 1. Leitura instantânea local para resposta sem latência
    const localAll = storageService.getGateRecords(undefined, undefined, sId, activeYear);
    setRecords(applyActiveFilters(localAll));
    setIsLoading(localAll.length === 0);

    // 2. Sincronização em nuvem (Firestore) como fonte de verdade multi-dispositivo
    try {
      const cloudAll = await firestoreService.getGateRecords(undefined, sId, activeYear);
      const localLatest = storageService.getGateRecords(undefined, undefined, sId, activeYear);
      const mergedMap = new Map<string, GateRecord>();

      // Nuvem primeiro, preservando registros locais recém-lançados que ainda não retornaram
      cloudAll.forEach(r => {
        if (r && r.id) mergedMap.set(r.id, r);
      });
      localLatest.forEach(r => {
        if (r && r.id && !mergedMap.has(r.id)) {
          mergedMap.set(r.id, r);
        }
      });

      const mergedList = Array.from(mergedMap.values()).sort((a, b) => {
        const dateA = normalizeDateStr(a.date) || a.date || '';
        const dateB = normalizeDateStr(b.date) || b.date || '';
        if (dateB !== dateA) return dateB.localeCompare(dateA);
        return (b.time || '').localeCompare(a.time || '');
      });

      if (mergedList.length > 0 || cloudAll.length > 0) {
        storageService.setGateRecords(mergedList, sId);
      }
      setRecords(applyActiveFilters(mergedList));
    } catch (err) {
      console.warn('Erro ao sincronizar registros de portaria com Firestore:', err);
      const fallbackLocal = storageService.getGateRecords(undefined, undefined, sId, activeYear);
      setRecords(applyActiveFilters(fallbackLocal));
    } finally {
      setIsLoading(false);
    }
  }, [applyActiveFilters]);

  useEffect(() => {
    fetchRecords();
  }, [fetchRecords, activeSchoolId]);

  // Atualiza a lista instantaneamente quando o listener em tempo real da Portaria do dia receber novos registros
  useEffect(() => {
    const handleGateSync = (ev: Event) => {
      const scope = (ev as CustomEvent)?.detail?.scope;
      if (scope === 'gate' || scope === 'full') {
        const sId = storageService.getActiveSchoolId();
        const latestLocal = storageService.getGateRecords(undefined, undefined, sId);
        setRecords(applyActiveFilters(latestLocal));
      }
    };
    window.addEventListener('sigaescola-data-synced', handleGateSync);
    return () => window.removeEventListener('sigaescola-data-synced', handleGateSync);
  }, [applyActiveFilters]);

  // When studentId changes in form, auto-fill student details
  const handleStudentSelect = (id: string) => {
    setStudentId(id);
    setUnauthorizedPickupConfirmed(false);
    const st = students.find(s => s.id === id);
    if (st) {
      const baseGuardian = (st.guardianName || '').trim();
      const rel = (st.guardianRelationship || 'Responsável').trim();
      setGuardianOrAuthorizedPerson(baseGuardian ? `${baseGuardian} (${rel})` : '');
      setGuardianPhone(st.guardianPhone || '');
    }
  };

  const handleCreateRecord = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const st = students.find(s => s.id === studentId);
    if (!st) {
      setErrorMsg('Selecione um estudante válido para registrar a movimentação.');
      return;
    }

    const cleanReason = reason.trim();
    if (!cleanReason) {
      setErrorMsg('Informe o motivo / justificativa da entrada ou saída.');
      return;
    }

    if (type === 'saida_antecipada' && isUnauthorizedEarlyExit && !unauthorizedPickupConfirmed) {
      setErrorMsg(
        'O acompanhante informado não consta na lista de responsáveis autorizados. Confirme a autorização expressa do responsável legal antes de liberar a saída.'
      );
      return;
    }

    const resolvedPeriod: SchoolPeriod =
      selectedPeriod ||
      findPeriodByTime(time, schoolPeriods) ||
      schoolPeriods[0] || {
        id: 'extra',
        nome: 'Fora do horário regular',
        inicio: time || '07:00',
        fim: time || '07:00',
        tipo: 'aula',
      };

    setIsSubmitting(true);
    const sId = storageService.getActiveSchoolId();
    const normalizedDate = normalizeDateStr(recordDate) || recordDate || todayStr;
    const isRetro = normalizedDate < todayStr;
    const nowIso = new Date().toISOString();

    const finalNotes =
      type === 'saida_antecipada' && isUnauthorizedEarlyExit
        ? `[ALERTA ENTRADAS & SAÍDAS: Acompanhante não listado na ficha — liberação autorizada]${notes.trim() ? ` ${notes.trim()}` : ''}`
        : notes.trim();

    if (isArchived) {
      setIsSubmitting(false);
      return;
    }

    const payload: GateRecord = {
      id: `gate-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      studentId: st.id,
      studentName: st.name,
      classId: st.classId,
      className: st.className,
      date: normalizedDate,
      time: time || new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      type,
      classPeriodId: resolvedPeriod.id,
      classPeriodName: formatPeriodLabel(resolvedPeriod),
      classPeriodType: resolvedPeriod.tipo,
      reason: cleanReason,
      guardianOrAuthorizedPerson: guardianOrAuthorizedPerson.trim() || st.guardianName || 'Responsável / Entradas & Saídas',
      guardianPhone: guardianPhone.trim() || st.guardianPhone || '',
      recordedBy: operatorName || 'AOE - Entradas & Saídas',
      notes: finalNotes,
      isRetroactive: isRetro,
      registeredAt: nowIso,
      schoolId: sId,
      anoLetivo: activeYear,
    };

    try {
      // 1. Gravação local imediata (garante persistência instantânea)
      storageService.createGateRecord(payload, sId);

      // 2. Persistência confirmada no Cloud Firestore
      let cloudSyncFailed = false;
      try {
        await firestoreService.saveGateRecord(payload, sId);
      } catch (cloudErr) {
        cloudSyncFailed = true;
        console.warn('Falha ao confirmar registro de portaria na nuvem Firestore:', cloudErr);
      }

      // 2B. Sincronização Automática Portaria -> Chamada AOE (Entrada Tardia)
      let attendanceSyncSuffix = '';
      if (type === 'entrada_tardia') {
        const syncRes = await storageService.syncLateArrivalToAttendance(
          st,
          normalizedDate,
          payload.time,
          cleanReason,
          payload.recordedBy,
          sId
        );
        if (syncRes.updatedAttendance) {
          attendanceSyncSuffix =
            ' A falta injustificada da Frequência Diária foi atualizada automaticamente para "Atraso" e o estudante saiu da fila de cobrança de falta do dia.';
        } else if (syncRes.removedAlertsCount > 0) {
          attendanceSyncSuffix = ' Pendência de cobrança de falta do dia removida automaticamente.';
        }
        window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope: 'full' } }));
        if (onAttendanceSynced) {
          await onAttendanceSynced();
        }
      } else {
        window.dispatchEvent(new CustomEvent('sigaescola-data-synced', { detail: { scope: 'gate' } }));
      }

      const movLabel = type === 'entrada_tardia' ? 'Entrada tardia' : 'Saída antecipada';
      const tutorName = (st.tutor || '').trim();
      publishSchoolNotification({
        schoolId: sId,
        category: 'portaria',
        priority: type === 'saida_antecipada' ? 'media' : 'baixa',
        title: `${movLabel}: ${st.name} (${st.className})`,
        message: `Registrado às ${payload.time} (${payload.classPeriodName || 'Entradas & Saídas'}). Motivo: ${cleanReason}. Responsável: ${payload.guardianOrAuthorizedPerson}.`,
        createdBy: payload.recordedBy,
        targetRoles: GESTAO_ADMIN_ROLES,
        targetUserNames:
          tutorName && tutorName.toLowerCase() !== 'não informado' && tutorName.toLowerCase() !== 'sem tutor'
            ? [tutorName]
            : undefined,
        excludeActorName: payload.recordedBy,
        actionModule: 'diario',
        actionSubTab: 'portaria',
        actionLabel: 'Abrir Entradas & Saídas',
        referenceId: payload.id,
      });

      // 3. Garante que o filtro ativo exiba imediatamente o registro recém-salvo
      let nextPreset = dateFilterPreset;
      let nextDate = selectedDate;
      let nextClass = selectedClassFilter;

      const matchesCurrentDate =
        nextPreset === 'todas' ||
        (nextPreset === '7dias' && normalizedDate >= getDaysAgoStr(7)) ||
        (nextDate && nextDate !== 'todas' && isSameDay(normalizedDate, nextDate));

      if (!matchesCurrentDate) {
        if (isSameDay(normalizedDate, todayStr)) {
          nextPreset = 'hoje';
          nextDate = todayStr;
        } else if (isSameDay(normalizedDate, getYesterdayStr())) {
          nextPreset = 'ontem';
          nextDate = getYesterdayStr();
        } else {
          nextPreset = 'personalizada';
          nextDate = normalizedDate;
        }
        setDateFilterPreset(nextPreset);
        setSelectedDate(nextDate);
      }

      if (
        nextClass !== 'todas' &&
        (st.classId || '').trim().toLowerCase() !== nextClass.trim().toLowerCase() &&
        (st.className || '').trim().toLowerCase() !== nextClass.trim().toLowerCase()
      ) {
        nextClass = 'todas';
        setSelectedClassFilter('todas');
      }

      const updatedAll = storageService.getGateRecords(undefined, undefined, sId);
      setRecords(applyActiveFilters(updatedAll, nextPreset, nextDate, nextClass));

      const tipoLabel = type === 'entrada_tardia' ? 'Entrada Tardia' : 'Saída Antecipada';
      const baseSuccess = isRetro
        ? `Registro Retroativo (${formatDateBR(normalizedDate)}) de ${tipoLabel} gravado com sucesso!`
        : `Movimentação de ${tipoLabel} registrada com sucesso para ${st.name}!`;

      setSuccessMsg(
        cloudSyncFailed
          ? `${baseSuccess}${attendanceSyncSuffix} (Salvo localmente; a sincronização em nuvem será retomada automaticamente.)`
          : `${baseSuccess}${attendanceSyncSuffix}`
      );
      setTimeout(() => setSuccessMsg(null), 7000);

      // Reset form
      setStudentId('');
      setReason('');
      setNotes('');
      setGuardianOrAuthorizedPerson('');
      setGuardianPhone('');
      setUnauthorizedPickupConfirmed(false);
      setRecordDate(todayStr);
      setIsFormOpen(false);
    } catch (err: any) {
      console.error('Erro ao salvar registro de entradas e saídas:', err);
      setErrorMsg('Não foi possível salvar o registro de Entradas & Saídas. Tente novamente.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const confirmDeleteRecord = async () => {
    if (!recordToDelete || isArchived) return;
    setIsDeletingRecord(true);
    const id = recordToDelete.id;
    const sId = storageService.getActiveSchoolId();

    storageService.deleteGateRecord(id, sId);
    try {
      await firestoreService.deleteGateRecord(id);
    } catch (e) {
      console.warn('Erro ao excluir registro de portaria no Firestore:', e);
    }
    setRecords(prev => prev.filter(r => r.id !== id));
    setRecordToDelete(null);
    setIsDeletingRecord(false);
  };

  const filteredRecords = records.filter(r => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      (r.studentName || '').toLowerCase().includes(q) ||
      (r.className || '').toLowerCase().includes(q) ||
      (r.reason || '').toLowerCase().includes(q) ||
      (r.guardianOrAuthorizedPerson || '').toLowerCase().includes(q) ||
      (r.classPeriodName || '').toLowerCase().includes(q)
    );
  });

  const totalLateEntries = records.filter(r => r.type === 'entrada_tardia').length;
  const totalEarlyExits = records.filter(r => r.type === 'saida_antecipada').length;

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 sm:p-6 shadow-xs">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-slate-900">
              Entradas &amp; Saídas
            </h2>
            <InfoTooltip
              title="Entradas & Saídas"
              content="Registro oficial de atrasos e dispensas antecipadas mediante termo de responsabilidade do responsável legal."
            />
          </div>

          {!isArchived && (
            <div className="flex flex-wrap items-center gap-3">
              <button
                onClick={() => setIsFormOpen(!isFormOpen)}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Novo registro</span>
              </button>
            </div>
          )}
        </div>

        {/* Counters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-5 pt-4 border-t border-slate-100">
          <div className="bg-slate-50 rounded-lg p-3 border border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2 text-slate-600 text-xs font-medium">
              <Clock className="w-4 h-4 text-slate-500" />
              <span>Movimentações</span>
            </div>
            <span className="text-base font-extrabold text-slate-900 tabular-nums">{records.length}</span>
          </div>

          <div className="bg-amber-50/70 rounded-lg p-3 border border-amber-200 flex items-center justify-between">
            <div className="flex items-center gap-2 text-amber-800 text-xs font-medium">
              <ArrowRightCircle className="w-4 h-4 text-amber-600" />
              <span>Atrasos</span>
            </div>
            <span className="text-base font-extrabold text-amber-900 tabular-nums">{totalLateEntries}</span>
          </div>

          <div className="bg-purple-50/70 rounded-lg p-3 border border-purple-200 flex items-center justify-between">
            <div className="flex items-center gap-2 text-purple-800 text-xs font-medium">
              <ArrowLeftCircle className="w-4 h-4 text-purple-600" />
              <span>Saídas antecipadas</span>
            </div>
            <span className="text-base font-extrabold text-purple-900 tabular-nums">{totalEarlyExits}</span>
          </div>
        </div>
      </div>

      {/* Success Alert */}
      {successMsg && (
        <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 px-4 py-3 rounded-xl flex items-center gap-2 text-xs font-semibold animate-in fade-in">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Form Dropdown / Modal */}
      {isFormOpen && (
        <div className="bg-white rounded-xl border border-blue-200 p-5 shadow-md animate-in slide-in-from-top-4 duration-200">
          <div className="flex items-center justify-between mb-4 pb-2 border-b border-slate-100">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <DoorOpen className="w-4 h-4 text-blue-600" />
              <span>Novo Registro</span>
            </h3>
            <button
              onClick={() => setIsFormOpen(false)}
              className="text-xs text-slate-400 hover:text-slate-600 font-medium cursor-pointer"
            >
              Fechar
            </button>
          </div>

          <form onSubmit={handleCreateRecord} className="space-y-4">
            {/* Linha 1 do Formulário: Tipo, Turma/Estudante e Data/Horário com Retroatividade */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Type */}
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">Tipo</label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setType('entrada_tardia')}
                    className={`px-3 py-2 rounded-lg text-xs font-bold border flex items-center justify-center gap-1.5 cursor-pointer ${
                      type === 'entrada_tardia'
                        ? 'bg-amber-600 text-white border-amber-600 shadow-2xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <ArrowRightCircle className="w-3.5 h-3.5" />
                    <span>Entrada Tardia</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setType('saida_antecipada')}
                    className={`px-3 py-2 rounded-lg text-xs font-bold border flex items-center justify-center gap-1.5 cursor-pointer ${
                      type === 'saida_antecipada'
                        ? 'bg-purple-600 text-white border-purple-600 shadow-2xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <ArrowLeftCircle className="w-3.5 h-3.5" />
                    <span>Saída Antecipada</span>
                  </button>
                </div>
              </div>

              {/* Student selection with Class Filter */}
              <div className="space-y-2">
                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Turma</label>
                  <select
                    value={formClassFilter}
                    onChange={e => {
                      setFormClassFilter(e.target.value);
                      setStudentId('');
                    }}
                    className="w-full text-xs py-2 px-2.5 bg-slate-50 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  >
                    <option value="todas">Todas as turmas ({students.length})</option>
                    {classes.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({students.filter(s => s.classId === c.id).length})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Estudante</label>
                  <select
                    value={studentId}
                    onChange={e => handleStudentSelect(e.target.value)}
                    required
                    className="w-full text-xs py-2 px-2.5 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-hidden font-medium"
                  >
                    <option value="">Selecione o estudante</option>
                    {students
                      .filter(s => formClassFilter === 'todas' || s.classId === formClassFilter)
                      .map(s => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.className} • RA: {s.ra})
                        </option>
                      ))}
                  </select>
                </div>
              </div>

              {/* Data da Movimentação & Horário (com suporte total a lançamento retroativo) */}
              <div className="space-y-2">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-bold text-slate-700">Data</label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setRecordDate(todayStr)}
                        className={`text-[10px] px-1.5 py-0.5 rounded font-bold cursor-pointer transition-colors ${
                          recordDate === todayStr ? 'bg-blue-600 text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                        }`}
                      >
                        Hoje
                      </button>
                      <button
                        type="button"
                        onClick={() => setRecordDate(getYesterdayStr())}
                        className={`text-[10px] px-1.5 py-0.5 rounded font-bold cursor-pointer transition-colors ${
                          recordDate === getYesterdayStr() ? 'bg-blue-600 text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                        }`}
                      >
                        Ontem
                      </button>
                      <button
                        type="button"
                        onClick={() => setRecordDate(getBeforeYesterdayStr())}
                        className={`text-[10px] px-1.5 py-0.5 rounded font-bold cursor-pointer transition-colors ${
                          recordDate === getBeforeYesterdayStr() ? 'bg-blue-600 text-white' : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                        }`}
                      >
                        Anteontem
                      </button>
                    </div>
                  </div>
                  <input
                    type="date"
                    value={recordDate}
                    max={todayStr}
                    onChange={e => setRecordDate(e.target.value)}
                    required
                    className="w-full text-xs py-2 px-2.5 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-hidden font-semibold"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">Horário</label>
                  <input
                    type="time"
                    value={time}
                    onChange={e => handleTimeChange(e.target.value)}
                    required
                    className="w-full text-xs py-2 px-2.5 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                  />
                </div>

                <div>
                  <label className="text-xs font-bold text-slate-700 block mb-1">
                    {type === 'entrada_tardia' ? 'Aula de entrada *' : 'Aula de saída *'}
                  </label>
                  <select
                    value={selectedPeriod?.id || ''}
                    onChange={e => setSelectedPeriodId(e.target.value)}
                    required
                    className="w-full text-xs py-2 px-2.5 bg-blue-50/70 border border-blue-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-hidden font-bold text-slate-800"
                  >
                    {schoolPeriods.map(p => (
                      <option key={p.id} value={p.id}>
                        {p.tipo === 'intervalo' ? '☕ ' : '📚 '}
                        {p.nome} ({p.inicio} – {p.fim})
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            {/* Alerta Visual de Registro Retroativo */}
            {isFormRetroactive && (
              <div className="bg-amber-50 border border-amber-300 text-amber-900 px-3.5 py-2.5 rounded-xl flex items-start gap-2.5 text-xs animate-in fade-in">
                <History className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <span className="font-extrabold text-amber-950">Registro retroativo ({formatDateBR(recordDate)}):</span> gravado com selo de data retroativa e auditoria.
                </div>
              </div>
            )}

            {/* Painel de Conferência de Responsáveis Autorizados (Saída Antecipada) */}
            {type === 'saida_antecipada' && selectedStudent && (
              <div className="bg-purple-50/70 border border-purple-200 rounded-xl p-3.5 space-y-2.5 animate-in fade-in">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-purple-950">
                    <Users className="w-4 h-4 text-purple-700 shrink-0" />
                    <span>Responsáveis Autorizados na Ficha de {selectedStudent.name}</span>
                  </div>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white text-purple-800 border border-purple-200">
                    Conferência Obrigatória de Retirada
                  </span>
                </div>

                {authorizedGuardiansList.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {authorizedGuardiansList.map((auth, idx) => {
                      const label = `${auth.name} (${auth.relationship})`;
                      const isSelected =
                        normalizePersonNameForMatch(guardianOrAuthorizedPerson) ===
                        normalizePersonNameForMatch(auth.name);
                      return (
                        <button
                          key={`${auth.name}-${idx}`}
                          type="button"
                          onClick={() => {
                            setGuardianOrAuthorizedPerson(label);
                            if (auth.phone) setGuardianPhone(auth.phone);
                            setUnauthorizedPickupConfirmed(false);
                          }}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-emerald-600 text-white border-emerald-600 shadow-2xs'
                              : 'bg-white text-slate-800 border-purple-200 hover:border-purple-400 hover:bg-purple-50'
                          }`}
                        >
                          <ShieldCheck className={`w-3.5 h-3.5 shrink-0 ${isSelected ? 'text-white' : 'text-emerald-600'}`} />
                          <span>{auth.name}</span>
                          <span
                            className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${
                              isSelected ? 'bg-emerald-700 text-emerald-50' : 'bg-purple-100 text-purple-800'
                            }`}
                          >
                            {auth.relationship}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-amber-800 font-semibold">
                    Nenhum responsável nominal cadastrado na ficha deste estudante. Valide documento oficial e ligue para o telefone de contato antes da liberação.
                  </p>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Reason */}
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">
                  Motivo
                </label>
                <input
                  type="text"
                  value={reason}
                  onChange={e => setReason(e.target.value)}
                  placeholder="Ex: Consulta médica, transporte"
                  required
                  className="w-full text-xs py-2 px-3 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>

              {/* Guardian / Authorized Person */}
              <div>
                <label className="text-xs font-bold text-slate-700 block mb-1">
                  Responsável
                </label>
                <input
                  type="text"
                  value={guardianOrAuthorizedPerson}
                  onChange={e => {
                    setGuardianOrAuthorizedPerson(e.target.value);
                    setUnauthorizedPickupConfirmed(false);
                  }}
                  placeholder="Nome e parentesco"
                  required
                  className={`w-full text-xs py-2 px-3 border rounded-lg focus:ring-2 focus:outline-hidden ${
                    isUnauthorizedEarlyExit
                      ? 'border-rose-400 bg-rose-50/40 focus:ring-rose-500'
                      : accompanistCheck.status === 'authorized'
                      ? 'border-emerald-400 bg-emerald-50/30 focus:ring-emerald-500'
                      : 'border-slate-200 focus:ring-blue-500'
                  }`}
                />
                {type === 'saida_antecipada' && accompanistCheck.status === 'authorized' && (
                  <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700">
                    <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>Acompanhante consta na lista de responsáveis autorizados.</span>
                  </p>
                )}
              </div>
            </div>

            {/* Alerta Visual de Segurança: Acompanhante não consta na lista de autorizados */}
            {type === 'saida_antecipada' && isUnauthorizedEarlyExit && selectedStudent && (
              <div className="bg-rose-50 border-2 border-rose-300 text-rose-950 rounded-xl p-3.5 space-y-2.5 animate-in fade-in">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                  <div className="text-xs space-y-1">
                    <p className="font-extrabold text-rose-900">
                      ATENÇÃO: Acompanhante NÃO consta na lista de responsáveis autorizados!
                    </p>
                    <p className="text-rose-800 leading-relaxed">
                      O nome informado (<strong>{guardianOrAuthorizedPerson.trim()}</strong>) não coincide com o(s) responsável(is) cadastrado(s) na ficha de{' '}
                      <strong>{selectedStudent.name}</strong> (
                      {authorizedGuardiansList.map(g => `${g.name} - ${g.relationship}`).join(', ')}).
                      Confira documento oficial com foto e confirme autorização expressa do responsável legal antes de liberar a saída.
                    </p>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs font-bold text-rose-900 bg-white/80 border border-rose-200 rounded-lg px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={unauthorizedPickupConfirmed}
                    onChange={e => setUnauthorizedPickupConfirmed(e.target.checked)}
                    className="w-4 h-4 rounded border-rose-400 text-rose-600 focus:ring-rose-500"
                  />
                  <span>Confirmo que validei a identidade e obtive autorização expressa do responsável legal.</span>
                </label>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Phone */}
              <div>
                <label className="text-xs font-medium text-slate-600 block mb-1">Telefone</label>
                <input
                  type="text"
                  value={guardianPhone}
                  onChange={e => setGuardianPhone(e.target.value)}
                  placeholder="(11) 99999-9999"
                  className="w-full text-xs py-2 px-3 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>

              {/* Notes */}
              <div>
                <label className="text-xs font-medium text-slate-600 block mb-1">Observações</label>
                <input
                  type="text"
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="Ex: Termo assinado pelo responsável"
                  className="w-full text-xs py-2 px-3 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                />
              </div>
            </div>

            {errorMsg && (
              <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs font-semibold flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setIsFormOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isSubmitting || !studentId || !reason.trim()}
                className="px-5 py-2 text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg shadow-sm transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{isSubmitting ? 'Salvando...' : 'Salvar registro'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Filter and Search Bar com Filtros Recolhíveis */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Buscar aluno, turma ou motivo..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full text-xs pl-8 pr-3 py-2 border border-slate-200 rounded-lg focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowFilters(prev => !prev)}
            className={`px-3 py-2 rounded-lg text-xs font-bold border flex items-center justify-center gap-1.5 cursor-pointer transition-colors shrink-0 ${
              showFilters || dateFilterPreset !== 'hoje' || selectedClassFilter !== 'todas'
                ? 'bg-blue-50 text-blue-700 border-blue-200'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Filtros</span>
            <span className="text-[10px] px-1.5 py-0.2 rounded bg-white border border-current/20">
              {dateFilterPreset === 'hoje'
                ? 'Hoje'
                : dateFilterPreset === 'ontem'
                ? 'Ontem'
                : dateFilterPreset === '7dias'
                ? '7 dias'
                : dateFilterPreset === 'todas'
                ? 'Todas'
                : formatDateBR(selectedDate)}
              {selectedClassFilter !== 'todas' ? ' • Turma' : ''}
            </span>
            <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showFilters ? 'rotate-180' : ''}`} />
          </button>
        </div>

        {showFilters && (
          <div className="pt-3 border-t border-slate-100 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-3 animate-in fade-in duration-150">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setDateFilterPreset('hoje');
                  setSelectedDate(todayStr);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  dateFilterPreset === 'hoje'
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                Hoje
              </button>

              <button
                type="button"
                onClick={() => {
                  setDateFilterPreset('ontem');
                  setSelectedDate(getYesterdayStr());
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  dateFilterPreset === 'ontem'
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                Ontem
              </button>

              <button
                type="button"
                onClick={() => {
                  setDateFilterPreset('7dias');
                  setSelectedDate('ultimos_7_dias');
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  dateFilterPreset === '7dias'
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                7 dias
              </button>

              <button
                type="button"
                onClick={() => {
                  setDateFilterPreset('todas');
                  setSelectedDate('todas');
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                  dateFilterPreset === 'todas'
                    ? 'bg-blue-600 text-white border-blue-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                Todas
              </button>

              <input
                type="date"
                value={dateFilterPreset === 'personalizada' ? selectedDate : ''}
                onChange={e => {
                  setDateFilterPreset('personalizada');
                  setSelectedDate(e.target.value);
                }}
                className="text-xs font-semibold text-slate-700 border border-slate-200 rounded-lg px-2 py-1 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
                title="Data específica"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="text-xs text-slate-500">Turma:</label>
              <select
                value={selectedClassFilter}
                onChange={e => setSelectedClassFilter(e.target.value)}
                className="text-xs font-semibold text-slate-700 border border-slate-200 rounded-lg px-2.5 py-1.5 focus:ring-2 focus:ring-blue-500 focus:outline-hidden"
              >
                <option value="todas">Todas</option>
                {classes.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>

      {/* Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
        {isLoading ? (
          <div className="p-8 text-center text-xs text-slate-400 animate-pulse">
            Carregando...
          </div>
        ) : filteredRecords.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <DoorOpen className="w-10 h-10 text-slate-300 mx-auto" />
            <p className="text-sm font-semibold text-slate-700">Nenhum registro encontrado.</p>
            {!isArchived && (
              <button
                type="button"
                onClick={() => setIsFormOpen(true)}
                className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Novo registro</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold uppercase tracking-wider text-[10px]">
                <tr>
                  <th className="py-3 px-4">Data, Horário & Tipo</th>
                  <th className="py-3 px-4">Estudante & Turma</th>
                  <th className="py-3 px-4">Motivo Apresentado</th>
                  <th className="py-3 px-4">Responsável / Autorização</th>
                  <th className="py-3 px-4">Registrado Por</th>
                  <th className="py-3 px-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRecords.map(record => (
                  <tr key={record.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <div className="flex flex-col gap-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded text-xs">
                            {formatDateBR(record.date)} • {record.time}
                          </span>
                          {(record.isRetroactive || record.date < todayStr) && (
                            <span
                              className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300"
                              title={`Lançamento efetuado a posteriori para a data de ${formatDateBR(record.date)}`}
                            >
                              <History className="w-3 h-3 text-amber-700" />
                              <span>Retroativo</span>
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          {record.type === 'entrada_tardia' ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                              <ArrowRightCircle className="w-3 h-3 text-amber-600" />
                              <span>Entrada Tardia</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-purple-50 text-purple-800 border border-purple-200">
                              <ArrowLeftCircle className="w-3 h-3 text-purple-600" />
                              <span>Saída Antecipada</span>
                            </span>
                          )}
                        </div>
                        {(() => {
                          const resolvedFallback = !record.classPeriodName ? findPeriodByTime(record.time, schoolPeriods) : null;
                          const periodText = record.classPeriodName || (resolvedFallback ? formatPeriodLabel(resolvedFallback) : null);
                          const isBreak = record.classPeriodType === 'intervalo' || resolvedFallback?.tipo === 'intervalo';
                          if (!periodText) return null;
                          return (
                            <span
                              className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-md border w-fit ${
                                isBreak
                                  ? 'bg-amber-50 text-amber-900 border-amber-200'
                                  : 'bg-blue-50 text-blue-800 border-blue-200'
                              }`}
                            >
                              <BookOpen className="w-3 h-3 shrink-0" />
                              <span>
                                {record.type === 'entrada_tardia' ? 'Chegou na: ' : 'Saiu na: '}
                                {periodText}
                              </span>
                            </span>
                          );
                        })()}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      {onOpenStudentDetail && record.studentId ? (
                        <button
                          type="button"
                          onClick={() => onOpenStudentDetail(record.studentId)}
                          className="font-bold text-slate-900 hover:text-indigo-700 hover:underline text-left cursor-pointer"
                          title="Abrir Dossiê 360° do Estudante"
                        >
                          {record.studentName}
                        </button>
                      ) : (
                        <div className="font-bold text-slate-900">{record.studentName}</div>
                      )}
                      <div className="text-[11px] text-slate-500 font-medium">{record.className}</div>
                    </td>
                    <td className="py-3.5 px-4 max-w-xs">
                      <span className="text-slate-800 font-medium block">{record.reason}</span>
                      {record.notes && (
                        <span className="text-[11px] text-slate-500 italic block mt-0.5">
                          Obs: {record.notes}
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="font-semibold text-slate-700">{record.guardianOrAuthorizedPerson}</div>
                      {record.guardianPhone && (
                        <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                          <Phone className="w-3 h-3 text-slate-400" />
                          <span>{record.guardianPhone}</span>
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-slate-600 text-[11px]">
                      {record.recordedBy}
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      {!isArchived && (
                        <button
                          type="button"
                          onClick={() => setRecordToDelete(record)}
                          className="text-slate-400 hover:text-rose-600 p-1.5 rounded-lg hover:bg-rose-50 transition-colors cursor-pointer"
                          title="Excluir registro"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal de Confirmação para Excluir Registro de Portaria */}
      {recordToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs animate-in fade-in duration-150">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
            <div className="w-12 h-12 rounded-2xl bg-rose-100 text-rose-600 flex items-center justify-center mx-auto mb-4 shadow-xs">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-slate-900 text-center">
              Excluir Registro de Entradas &amp; Saídas
            </h3>
            <p className="text-xs text-slate-600 text-center mt-2 leading-relaxed">
              Deseja realmente remover o registro de movimentação de{' '}
              <strong className="text-slate-900">{recordToDelete.studentName}</strong> ({recordToDelete.className})?
            </p>
            <div className="mt-3 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-center text-[11px] text-slate-500">
              Tipo: <span className="font-semibold text-slate-800">{recordToDelete.type === 'entrada_tardia' ? 'Entrada Tardia' : 'Saída Antecipada'}</span> • Horário: <span className="font-semibold text-slate-800">{recordToDelete.time}</span>
            </div>
            <div className="mt-6 flex items-center gap-3">
              <button
                type="button"
                onClick={() => setRecordToDelete(null)}
                disabled={isDeletingRecord}
                className="flex-1 py-2.5 px-4 rounded-xl border border-slate-300 text-slate-700 font-semibold text-xs hover:bg-slate-50 transition-all cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmDeleteRecord}
                disabled={isDeletingRecord}
                className="flex-1 py-2.5 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs shadow-xs transition-all cursor-pointer flex items-center justify-center gap-2"
              >
                {isDeletingRecord ? (
                  <span>Excluindo...</span>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Sim, Excluir</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
