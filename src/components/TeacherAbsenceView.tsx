import React, { useState, useEffect, useMemo } from 'react';
import {
  FileText,
  Search,
  Calendar,
  ShieldCheck,
  Stethoscope,
  CheckCircle2,
  User,
  Clock,
  BookOpen,
  Users,
  UserX,
  DoorOpen,
  Eye,
  Lock,
} from 'lucide-react';
import {
  SchoolClass,
  Student,
  AttendanceRecord,
  UserSession,
  TeacherScheduleSlot,
  GateRecord,
} from '../types';
import { InfoTooltip } from './InfoTooltip';
import { isStudentInClass, isRecordInClass } from './RealTimeAttendance';
import { firestoreService, isSameDay, deduplicateAttendanceRecords } from '../lib/firestoreService';
import { storageService } from '../data/storageService';
import { useAcademicYear } from '../contexts/AcademicYearContext';
import {
  evaluateTeacherAbsenceVisibility,
  getSchoolSchedulePeriods,
  isStudentTutorMatch,
  isTeacherAssignedToClass,
} from '../utils/scheduleUtils';
import { findActiveAbsenceForDate } from '../utils/atestadoUtils';
import { getLocalTodayStr } from '../utils/reportCalculator';

interface TeacherAbsenceViewProps {
  classes: SchoolClass[];
  students: Student[];
  teacherName: string;
  currentUser?: UserSession | null;
  onOpenStudentDetail?: (studentId: string) => void;
}

type DayStatusKind = 'ausente' | 'justificada' | 'atrasado' | 'saida_antecipada' | 'atestado';

interface DayConsultationEntry {
  id: string;
  studentId: string;
  studentName: string;
  studentRa: string;
  classId: string;
  className: string;
  date: string;
  kind: DayStatusKind;
  detail: string;
  periodInfo?: string;
  earlyExitInfo?: string;
  recordedBy: string;
  visibilityBadge?: string;
  isTutorado?: boolean;
}

const KIND_SORT_ORDER: Record<DayStatusKind, number> = {
  ausente: 0,
  atrasado: 1,
  saida_antecipada: 2,
  atestado: 3,
  justificada: 4,
};

export const TeacherAbsenceView: React.FC<TeacherAbsenceViewProps> = ({
  classes,
  students,
  teacherName,
  currentUser,
  onOpenStudentDetail,
}) => {
  const { activeYear } = useAcademicYear();
  const isProfessor = currentUser?.role === 'professor';
  const todayStr = getLocalTodayStr();

  const [selectedClassId, setSelectedClassId] = useState<string>('todas');
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [allStoredAttendance, setAllStoredAttendance] = useState<AttendanceRecord[]>(() =>
    storageService.getAttendanceRecords(undefined, undefined, undefined, activeYear)
  );
  const [teacherSchedules, setTeacherSchedules] = useState<TeacherScheduleSlot[]>(() =>
    storageService.getTeacherSchedules(undefined, activeYear)
  );
  const [gateRecords, setGateRecords] = useState<GateRecord[]>(() =>
    storageService.getGateRecords(undefined, undefined, undefined, activeYear)
  );
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [filterType, setFilterType] = useState<
    'todos' | 'ausentes' | 'atrasados' | 'saidas' | 'atestados'
  >('todos');
  const [isLoading, setIsLoading] = useState<boolean>(false);

  // Para o perfil Professor, prioriza turmas em que leciona ou onde possui tutorados;
  // se ainda não houver grade vinculada ao nome do docente, libera consulta das turmas da unidade.
  const { visibleClasses, hasTeacherScope } = useMemo(() => {
    if (!isProfessor) {
      return { visibleClasses: classes, hasTeacherScope: false };
    }
    const matched = classes.filter(cls => {
      const teachesCls = isTeacherAssignedToClass({
        cls,
        teacherName,
        teacherSchedules,
      });
      if (teachesCls) return true;
      return students.some(s => isStudentInClass(s, cls) && isStudentTutorMatch(s, teacherName));
    });
    if (matched.length > 0) {
      return { visibleClasses: matched, hasTeacherScope: true };
    }
    return { visibleClasses: classes, hasTeacherScope: false };
  }, [isProfessor, classes, teacherName, teacherSchedules, students]);

  useEffect(() => {
    if (selectedClassId !== 'todas' && !visibleClasses.some(c => c.id === selectedClassId)) {
      setSelectedClassId('todas');
    }
  }, [selectedClassId, visibleClasses]);

  const currentClass =
    selectedClassId === 'todas'
      ? null
      : visibleClasses.find(c => c.id === selectedClassId) || null;

  const fetchRecords = async () => {
    const sId = storageService.getActiveSchoolId();

    // Leitura local imediata para resposta instantânea
    const localAll = deduplicateAttendanceRecords(
      storageService.getAttendanceRecords(undefined, undefined, sId, activeYear)
    );
    const localForDate = localAll.filter(r => isSameDay(r.date, selectedDate));
    const localGate = storageService.getGateRecords(undefined, undefined, sId, activeYear);

    setAllStoredAttendance(localAll);
    setRecords(currentClass ? localForDate.filter(r => isRecordInClass(r, currentClass)) : localForDate);
    setTeacherSchedules(storageService.getTeacherSchedules(sId, activeYear));
    setGateRecords(localGate);

    if (localForDate.length === 0) {
      setIsLoading(true);
    }

    // Sincronização em segundo plano com Firestore / Demo Store
    try {
      const [allCloud, cloudGate, cloudSchedules] = await Promise.all([
        firestoreService.getAttendanceRecords(undefined, sId, true, activeYear).catch(() => null),
        firestoreService.getGateRecords(undefined, sId, activeYear).catch(() => []),
        firestoreService.getTeacherSchedules(sId, activeYear).catch(() => []),
      ]);

      if (cloudSchedules && cloudSchedules.length > 0) {
        storageService.setTeacherSchedules(cloudSchedules, sId, activeYear);
        setTeacherSchedules(cloudSchedules);
      }

      if (cloudGate && cloudGate.length > 0) {
        const mergedMap = new Map<string, GateRecord>();
        cloudGate.forEach(g => mergedMap.set(g.id, g));
        localGate.forEach(g => {
          if (!mergedMap.has(g.id)) mergedMap.set(g.id, g);
        });
        const merged = Array.from(mergedMap.values());
        storageService.setGateRecords(merged, sId);
        setGateRecords(merged);
      }

      if (Array.isArray(allCloud) && (allCloud.length > 0 || !firestoreService.isQuotaCurrentlyExceeded())) {
        const dedupedCloud = deduplicateAttendanceRecords(allCloud);
        storageService.setAttendanceRecords(dedupedCloud, sId);
        setAllStoredAttendance(dedupedCloud);
        const dateSlice = dedupedCloud.filter(r => isSameDay(r.date, selectedDate));
        setRecords(currentClass ? dateSlice.filter(r => isRecordInClass(r, currentClass)) : dateSlice);
      }
    } catch (e) {
      console.warn('Erro ao sincronizar consulta de ausências em TeacherAbsenceView:', e);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void fetchRecords();
  }, [selectedClassId, selectedDate]);

  // Atualiza automaticamente quando a AOE ou Portaria gravar registros em tempo real
  useEffect(() => {
    const handleLiveSync = () => {
      const sId = storageService.getActiveSchoolId();
      const allSynced = deduplicateAttendanceRecords(
        storageService.getAttendanceRecords(undefined, undefined, sId)
      );
      const dateSynced = allSynced.filter(r => isSameDay(r.date, selectedDate));
      setAllStoredAttendance(allSynced);
      setRecords(currentClass ? dateSynced.filter(r => isRecordInClass(r, currentClass)) : dateSynced);
      setGateRecords(storageService.getGateRecords(undefined, undefined, sId));
    };
    window.addEventListener('sigaescola-data-synced', handleLiveSync);
    return () => window.removeEventListener('sigaescola-data-synced', handleLiveSync);
  }, [selectedClassId, selectedDate, classes]);

  const formatDateDisplay = (dateStr: string) => {
    if (!dateStr) return '—';
    const [year, month, day] = dateStr.split('-');
    if (day && month && year) {
      return `${day}/${month}/${year}`;
    }
    return dateStr;
  };

  // Constrói lista enxuta e unificada do dia: apenas Ausentes, Atrasados e Atestados Ativos
  const dailyEntries = useMemo<DayConsultationEntry[]>(() => {
    const schoolPeriods = getSchoolSchedulePeriods();
    const gateToday = gateRecords.filter(g => isSameDay(g.date, selectedDate));
    const entriesByStudent = new Map<string, DayConsultationEntry>();

    const scopedStudents = currentClass
      ? students.filter(s => isStudentInClass(s, currentClass))
      : students;

    const checkTeacherAllowed = (st: {
      id: string;
      name: string;
      ra: string;
      classId: string;
      className: string;
      tutor?: string;
    }) => {
      const visibility = evaluateTeacherAbsenceVisibility({
        student: st,
        dateStr: selectedDate,
        teacherName,
        teacherSchedules,
        gateRecordsForDate: gateToday,
        schoolPeriods,
        classes,
        includeTaughtClassesAnyDay: true,
      });
      return {
        allowed: !isProfessor || !hasTeacherScope || visibility.allowed,
        badge: visibility.matchReasonLabel || (st.tutor ? `Tutor: ${st.tutor}` : ''),
        isTutorado: visibility.isTutorado,
      };
    };

    const getEarlyExitLabel = (studentId: string): string | undefined => {
      const early = gateToday.find(g => g.studentId === studentId && g.type === 'saida_antecipada');
      if (!early) return undefined;
      return `Foi embora mais cedo às ${early.time}${
        early.classPeriodName ? ` (${early.classPeriodName})` : ''
      }${early.accompanistName ? ` • Retirado por: ${early.accompanistName}` : ''}`;
    };

    const getLateGateForStudent = (studentId: string): GateRecord | undefined =>
      gateToday.find(g => g.studentId === studentId && g.type === 'entrada_tardia');

    // 1. Registros de frequência da ronda AOE no dia (somente não-presentes)
    records.forEach(rec => {
      if (!rec.studentId || rec.studentId.startsWith('cls-marker-') || rec.status === 'presente') {
        return;
      }

      const studentObj =
        scopedStudents.find(s => s.id === rec.studentId) ||
        students.find(s => s.id === rec.studentId);

      const fallbackStudent = {
        id: rec.studentId,
        name: rec.studentName || studentObj?.name || 'Estudante',
        ra: studentObj?.ra || '—',
        classId: rec.classId || studentObj?.classId || '',
        className: rec.className || studentObj?.className || currentClass?.name || 'Turma',
        tutor: studentObj?.tutor || '',
      };

      const vis = checkTeacherAllowed(fallbackStudent);
      if (!vis.allowed) return;

      const lateGate = getLateGateForStudent(rec.studentId);
      let kind: DayStatusKind = 'ausente';
      let detail = 'Falta registrada na Frequência Diária';
      let periodInfo: string | undefined;

      if (rec.status === 'atestado_medico') {
        kind = 'atestado';
        detail = rec.medicalCertificate || rec.justification || 'Atestado médico protocolado';
        if (rec.medicalDays && rec.medicalDays > 1) {
          periodInfo = `Dia ${rec.medicalDayCurrent || 1} de ${rec.medicalDays}${
            rec.medicalEndDate ? ` • até ${formatDateDisplay(rec.medicalEndDate)}` : ''
          }`;
        } else {
          periodInfo = 'Ausência abonada (1 dia)';
        }
      } else if (rec.status === 'atraso' || Boolean(lateGate)) {
        kind = 'atrasado';
        detail = lateGate
          ? `Chegou atrasado às ${lateGate.time}${lateGate.reason ? ` — ${lateGate.reason}` : ''}`
          : rec.justification || 'Chegou atrasado (Entrada tardia registrada em Entradas & Saídas)';
        periodInfo = lateGate?.classPeriodName || undefined;
      } else if (rec.status === 'falta_justificada') {
        kind = 'justificada';
        detail = rec.justification || 'Ausência comunicada pela família';
        if (rec.justificationDays && rec.justificationDays > 1) {
          periodInfo = `Dia ${rec.justificationDayCurrent || 1} de ${rec.justificationDays}`;
        }
      }

      entriesByStudent.set(rec.studentId, {
        id: rec.id || `${rec.studentId}_${selectedDate}`,
        studentId: rec.studentId,
        studentName: fallbackStudent.name,
        studentRa: fallbackStudent.ra,
        classId: fallbackStudent.classId,
        className: fallbackStudent.className,
        date: selectedDate,
        kind,
        detail,
        periodInfo,
        earlyExitInfo: getEarlyExitLabel(rec.studentId),
        recordedBy: rec.recordedBy || 'AOE / Secretaria',
        visibilityBadge: vis.badge,
        isTutorado: vis.isTutorado,
      });
    });

    // 2. Atestados médicos ou justificativas vigentes em vários dias que cobrem selectedDate (mesmo se a turma ainda não passou na ronda)
    scopedStudents.forEach(st => {
      if (entriesByStudent.has(st.id)) return;
      const activeAbs = findActiveAbsenceForDate(allStoredAttendance, st.id, selectedDate);
      if (!activeAbs || activeAbs.status === 'presente') return;

      const vis = checkTeacherAllowed(st);
      if (!vis.allowed) return;

      const isMed = activeAbs.status === 'atestado_medico';
      const totalDays = isMed
        ? activeAbs.medicalDays || activeAbs.durationDays || 1
        : activeAbs.justificationDays || activeAbs.durationDays || 1;
      const curDay = isMed
        ? activeAbs.medicalDayCurrent || 1
        : activeAbs.justificationDayCurrent || 1;

      entriesByStudent.set(st.id, {
        id: `active_${activeAbs.id}_${selectedDate}`,
        studentId: st.id,
        studentName: st.name,
        studentRa: st.ra || '—',
        classId: st.classId,
        className: st.className,
        date: selectedDate,
        kind: isMed ? 'atestado' : 'justificada',
        detail: isMed
          ? activeAbs.medicalCertificate || activeAbs.justification || 'Atestado médico ativo'
          : activeAbs.justification || 'Falta justificada pela família',
        periodInfo:
          totalDays > 1
            ? `Dia ${curDay} de ${totalDays}${
                isMed && activeAbs.medicalEndDate ? ` • até ${formatDateDisplay(activeAbs.medicalEndDate)}` : ''
              }`
            : isMed
            ? 'Ausência abonada (1 dia)'
            : undefined,
        earlyExitInfo: getEarlyExitLabel(st.id),
        recordedBy: activeAbs.recordedBy || 'Secretaria / AOE',
        visibilityBadge: vis.badge,
        isTutorado: vis.isTutorado,
      });
    });

    // 3. Entradas tardias registradas na Portaria hoje (caso ainda não estejam na lista)
    gateToday
      .filter(g => g.type === 'entrada_tardia')
      .forEach(gate => {
        if (entriesByStudent.has(gate.studentId)) return;
        const stObj =
          scopedStudents.find(s => s.id === gate.studentId) ||
          students.find(s => s.id === gate.studentId);
        if (currentClass && stObj && !isStudentInClass(stObj, currentClass)) return;
        if (
          currentClass &&
          !stObj &&
          gate.classId !== currentClass.id &&
          gate.className !== currentClass.name
        ) {
          return;
        }

        const fallbackStudent = {
          id: gate.studentId,
          name: gate.studentName || stObj?.name || 'Estudante',
          ra: stObj?.ra || '—',
          classId: gate.classId || stObj?.classId || '',
          className: gate.className || stObj?.className || 'Turma',
          tutor: stObj?.tutor || '',
        };

        const vis = checkTeacherAllowed(fallbackStudent);
        if (!vis.allowed) return;

        entriesByStudent.set(gate.studentId, {
          id: `gate_${gate.id}`,
          studentId: gate.studentId,
          studentName: fallbackStudent.name,
          studentRa: fallbackStudent.ra,
          classId: fallbackStudent.classId,
          className: fallbackStudent.className,
          date: selectedDate,
          kind: 'atrasado',
          detail: `Chegou atrasado às ${gate.time}${gate.reason ? ` — ${gate.reason}` : ''}`,
          periodInfo: gate.classPeriodName || undefined,
          earlyExitInfo: getEarlyExitLabel(gate.studentId),
          recordedBy: gate.recordedBy || 'Entradas & Saídas / AOE',
          visibilityBadge: vis.badge,
          isTutorado: vis.isTutorado,
        });
      });

    // 4. Saídas antecipadas registradas na Portaria hoje (mesmo quando o aluno estava marcado como presente na chamada)
    gateToday
      .filter(g => g.type === 'saida_antecipada')
      .forEach(gate => {
        if (entriesByStudent.has(gate.studentId)) return;
        const stObj =
          scopedStudents.find(s => s.id === gate.studentId) ||
          students.find(s => s.id === gate.studentId);
        if (currentClass && stObj && !isStudentInClass(stObj, currentClass)) return;
        if (
          currentClass &&
          !stObj &&
          gate.classId !== currentClass.id &&
          gate.className !== currentClass.name
        ) {
          return;
        }

        const fallbackStudent = {
          id: gate.studentId,
          name: gate.studentName || stObj?.name || 'Estudante',
          ra: stObj?.ra || '—',
          classId: gate.classId || stObj?.classId || '',
          className: gate.className || stObj?.className || 'Turma',
          tutor: stObj?.tutor || '',
        };

        const vis = checkTeacherAllowed(fallbackStudent);
        if (!vis.allowed) return;

        const detailParts = [`Foi embora mais cedo às ${gate.time}`];
        if (gate.reason) detailParts.push(gate.reason);
        if (gate.accompanistName) detailParts.push(`Retirado por: ${gate.accompanistName}`);

        entriesByStudent.set(gate.studentId, {
          id: `gate_exit_${gate.id}`,
          studentId: gate.studentId,
          studentName: fallbackStudent.name,
          studentRa: fallbackStudent.ra,
          classId: fallbackStudent.classId,
          className: fallbackStudent.className,
          date: selectedDate,
          kind: 'saida_antecipada',
          detail: detailParts.join(' • '),
          periodInfo: gate.classPeriodName ? `Saiu na ${gate.classPeriodName}` : undefined,
          recordedBy: gate.recordedBy || 'Entradas & Saídas / AOE',
          visibilityBadge: vis.badge,
          isTutorado: vis.isTutorado,
        });
      });

    return Array.from(entriesByStudent.values()).sort((a, b) => {
      const orderDiff = KIND_SORT_ORDER[a.kind] - KIND_SORT_ORDER[b.kind];
      if (orderDiff !== 0) return orderDiff;
      const clsDiff = a.className.localeCompare(b.className, 'pt-BR');
      if (clsDiff !== 0) return clsDiff;
      return a.studentName.localeCompare(b.studentName, 'pt-BR');
    });
  }, [
    records,
    allStoredAttendance,
    gateRecords,
    selectedDate,
    students,
    currentClass,
    teacherName,
    teacherSchedules,
    classes,
    isProfessor,
    hasTeacherScope,
  ]);

  const counts = useMemo(() => {
    const ausentes = dailyEntries.filter(i => i.kind === 'ausente' || i.kind === 'justificada').length;
    const atrasados = dailyEntries.filter(i => i.kind === 'atrasado').length;
    const saidas = dailyEntries.filter(
      i => i.kind === 'saida_antecipada' || Boolean(i.earlyExitInfo)
    ).length;
    const atestados = dailyEntries.filter(i => i.kind === 'atestado').length;
    return {
      total: dailyEntries.length,
      ausentes,
      atrasados,
      saidas,
      atestados,
    };
  }, [dailyEntries]);

  const filteredList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dailyEntries.filter(item => {
      if (filterType === 'ausentes' && item.kind !== 'ausente' && item.kind !== 'justificada') {
        return false;
      }
      if (filterType === 'atrasados' && item.kind !== 'atrasado') {
        return false;
      }
      if (filterType === 'saidas' && item.kind !== 'saida_antecipada' && !item.earlyExitInfo) {
        return false;
      }
      if (filterType === 'atestados' && item.kind !== 'atestado') {
        return false;
      }
      if (!q) return true;
      return (
        item.studentName.toLowerCase().includes(q) ||
        item.className.toLowerCase().includes(q) ||
        item.studentRa.toLowerCase().includes(q) ||
        item.detail.toLowerCase().includes(q) ||
        (item.earlyExitInfo || '').toLowerCase().includes(q)
      );
    });
  }, [dailyEntries, filterType, searchQuery]);

  return (
    <div className="space-y-4">
      {/* Cabeçalho leve — Somente Consulta */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 shadow-2xs flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Eye className="w-4 h-4 text-emerald-600 shrink-0" />
          <h2 className="text-sm sm:text-base font-bold text-slate-900">
            Ausências do Dia
          </h2>
          <InfoTooltip
            title="Ausências do Dia"
            content="Consulta somente leitura de estudantes ausentes, atrasos, saídas antecipadas (Entradas & Saídas) e atestados ativos hoje. A Frequência Diária é operada pela AOE."
          />
          {isProfessor && hasTeacherScope && (
            <span className="text-xs text-slate-500 font-medium">
              · Minhas turmas
            </span>
          )}
        </div>

        {/* Filtros inline compactos */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1">
            <Calendar className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <input
              type="date"
              value={selectedDate}
              onChange={e => setSelectedDate(e.target.value)}
              className="text-xs font-bold text-slate-800 bg-transparent focus:outline-hidden cursor-pointer"
            />
          </div>

          <select
            value={selectedClassId}
            onChange={e => setSelectedClassId(e.target.value)}
            className="text-xs font-semibold text-slate-800 border border-slate-200 rounded-lg px-2.5 py-1.5 bg-slate-50 focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
          >
            <option value="todas">
              {isProfessor && hasTeacherScope
                ? `Minhas Turmas (${visibleClasses.length})`
                : `Todas as Turmas (${visibleClasses.length})`}
            </option>
            {visibleClasses.map(c => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.shift})
              </option>
            ))}
          </select>

          <div className="relative w-48 sm:w-56">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Buscar aluno ou turma..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              className="w-full text-xs pl-8 pr-2.5 py-1.5 border border-slate-200 rounded-lg focus:ring-2 focus:ring-emerald-500 focus:outline-hidden"
            />
          </div>
        </div>
      </div>

      {/* Resumo clicável (5 filtros rápidos compactos) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
        <button
          type="button"
          onClick={() => setFilterType('todos')}
          className={`text-left rounded-xl px-3.5 py-2.5 border transition-all cursor-pointer ${
            filterType === 'todos'
              ? 'bg-slate-900 text-white border-slate-900 shadow-xs'
              : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-50'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold opacity-80">
            <span>Total na Data</span>
            <Users className="w-3.5 h-3.5" />
          </div>
          <div className="text-lg font-extrabold mt-0.5 tabular-nums">{counts.total}</div>
        </button>

        <button
          type="button"
          onClick={() => setFilterType('ausentes')}
          className={`text-left rounded-xl px-3.5 py-2.5 border transition-all cursor-pointer ${
            filterType === 'ausentes'
              ? 'bg-rose-600 text-white border-rose-600 shadow-xs'
              : 'bg-rose-50/60 text-rose-900 border-rose-200 hover:bg-rose-100/70'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold opacity-90">
            <span>Ausentes</span>
            <UserX className="w-3.5 h-3.5" />
          </div>
          <div className="text-lg font-extrabold mt-0.5 tabular-nums">{counts.ausentes}</div>
        </button>

        <button
          type="button"
          onClick={() => setFilterType('atrasados')}
          className={`text-left rounded-xl px-3.5 py-2.5 border transition-all cursor-pointer ${
            filterType === 'atrasados'
              ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
              : 'bg-amber-50/70 text-amber-900 border-amber-200 hover:bg-amber-100/70'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold opacity-90">
            <span>Chegaram Atrasados</span>
            <Clock className="w-3.5 h-3.5" />
          </div>
          <div className="text-lg font-extrabold mt-0.5 tabular-nums">{counts.atrasados}</div>
        </button>

        <button
          type="button"
          onClick={() => setFilterType('saidas')}
          className={`text-left rounded-xl px-3.5 py-2.5 border transition-all cursor-pointer ${
            filterType === 'saidas'
              ? 'bg-purple-600 text-white border-purple-600 shadow-xs'
              : 'bg-purple-50/70 text-purple-900 border-purple-200 hover:bg-purple-100/70'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold opacity-90">
            <span>Saíram Mais Cedo</span>
            <DoorOpen className="w-3.5 h-3.5" />
          </div>
          <div className="text-lg font-extrabold mt-0.5 tabular-nums">{counts.saidas}</div>
        </button>

        <button
          type="button"
          onClick={() => setFilterType('atestados')}
          className={`text-left rounded-xl px-3.5 py-2.5 border transition-all cursor-pointer ${
            filterType === 'atestados'
              ? 'bg-cyan-700 text-white border-cyan-700 shadow-xs'
              : 'bg-cyan-50/70 text-cyan-900 border-cyan-200 hover:bg-cyan-100/70'
          }`}
        >
          <div className="flex items-center justify-between text-[11px] font-semibold opacity-90">
            <span>Atestado Ativo</span>
            <Stethoscope className="w-3.5 h-3.5" />
          </div>
          <div className="text-lg font-extrabold mt-0.5 tabular-nums">{counts.atestados}</div>
        </button>
      </div>

      {/* Lista enxuta de consulta */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-2xs overflow-hidden">
        {isLoading ? (
          <div className="p-8 text-center text-xs text-slate-400 animate-pulse">
            Carregando painel do dia...
          </div>
        ) : filteredList.length === 0 ? (
          <div className="p-8 text-center">
            <CheckCircle2 className="w-9 h-9 text-emerald-500 mx-auto mb-2" />
            <h3 className="text-sm font-bold text-slate-800">
              Nenhum registro de ausência, atraso, saída antecipada ou atestado para este filtro
            </h3>
            <p className="text-xs text-slate-500 mt-1">
              Data consultada: <strong>{formatDateDisplay(selectedDate)}</strong>
              {currentClass ? ` • Turma ${currentClass.name}` : ''}. Os dados são atualizados automaticamente conforme a AOE registra a Frequência Diária e Entradas &amp; Saídas.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredList.map(entry => {
              const badgeConfig =
                entry.kind === 'ausente'
                  ? {
                      label: 'Ausente',
                      cls: 'bg-rose-50 text-rose-800 border-rose-200',
                      icon: <UserX className="w-3 h-3 text-rose-600" />,
                    }
                  : entry.kind === 'atrasado'
                  ? {
                      label: 'Chegou Atrasado',
                      cls: 'bg-amber-50 text-amber-800 border-amber-200',
                      icon: <Clock className="w-3 h-3 text-amber-600" />,
                    }
                  : entry.kind === 'saida_antecipada'
                  ? {
                      label: 'Foi Embora Mais Cedo',
                      cls: 'bg-purple-50 text-purple-800 border-purple-200',
                      icon: <DoorOpen className="w-3 h-3 text-purple-600" />,
                    }
                  : entry.kind === 'atestado'
                  ? {
                      label: 'Atestado Ativo',
                      cls: 'bg-cyan-50 text-cyan-900 border-cyan-300',
                      icon: <Stethoscope className="w-3 h-3 text-cyan-700" />,
                    }
                  : {
                      label: 'Ausente (Justif.)',
                      cls: 'bg-amber-50/70 text-amber-900 border-amber-200',
                      icon: <FileText className="w-3 h-3 text-amber-600" />,
                    };

              return (
                <div
                  key={entry.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-slate-50/70 transition-colors"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full border shrink-0 ${badgeConfig.cls}`}
                      >
                        {badgeConfig.icon}
                        <span>{badgeConfig.label}</span>
                      </span>

                      {onOpenStudentDetail ? (
                        <button
                          type="button"
                          onClick={() => onOpenStudentDetail(entry.studentId)}
                          className="font-bold text-slate-900 hover:text-indigo-700 hover:underline text-xs sm:text-sm inline-flex items-center gap-1 truncate cursor-pointer text-left"
                          title="Abrir dossiê do estudante (modo consulta)"
                        >
                          <User className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>{entry.studentName}</span>
                        </button>
                      ) : (
                        <span className="font-bold text-slate-900 text-xs sm:text-sm inline-flex items-center gap-1 truncate">
                          <User className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          <span>{entry.studentName}</span>
                        </span>
                      )}

                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                        {entry.className}
                      </span>

                      {entry.visibilityBadge && (
                        <span
                          className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded border ${
                            entry.isTutorado
                              ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                              : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          }`}
                        >
                          {entry.isTutorado ? (
                            <Users className="w-2.5 h-2.5" />
                          ) : (
                            <BookOpen className="w-2.5 h-2.5" />
                          )}
                          <span>{entry.visibilityBadge}</span>
                        </span>
                      )}
                    </div>

                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                      <span>{entry.detail}</span>
                      {entry.periodInfo && (
                        <span className="text-[11px] font-semibold text-slate-500">
                          • {entry.periodInfo}
                        </span>
                      )}
                      {entry.earlyExitInfo && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-purple-700 bg-purple-50 border border-purple-200 px-1.5 py-0.5 rounded">
                          <DoorOpen className="w-3 h-3" />
                          <span>{entry.earlyExitInfo}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 text-[11px] text-slate-500">
                    <span className="inline-flex items-center gap-1 bg-slate-100 px-2 py-0.5 rounded font-medium">
                      <ShieldCheck className="w-3 h-3 text-indigo-600" />
                      <span>{entry.recordedBy}</span>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
