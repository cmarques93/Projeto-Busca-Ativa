import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Eye,
  FileText,
  Filter,
  Inbox,
  Printer,
  Search,
  Users,
  X,
} from 'lucide-react';
import {
  AttendanceRecord,
  SchoolClass,
  Student,
  UserSession,
} from '../types';
import {
  OcorrenciaRecord,
  TratativaFamilia,
} from '../data/ocorrenciasDefaults';
import { storageService } from '../data/storageService';
import { registrarAuditoria } from '../lib/auditService';
import { evaluateStudentBimesterRecurrence } from '../utils/ocorrenciasEnhancements';

interface ReportsDossiesTabProps {
  students: Student[];
  classes: SchoolClass[];
  ocorrencias: OcorrenciaRecord[];
  tratativasFamilia: TratativaFamilia[];
  attendanceRecords: AttendanceRecord[];
  startDate: string;
  endDate: string;
  activeAcademicYear: number;
  schoolName?: string;
  currentUser?: UserSession | null;
  onOpenStudentDetail?: (studentId: string) => void;
}

interface StudentDossierItem {
  key: string;
  nome: string;
  turma: string;
  tutor: string;
  studentObj?: Student;
  ocorrencias: OcorrenciaRecord[];
  tratativas: TratativaFamilia[];
  historicoFrequencia: AttendanceRecord[];
  attendanceRate: number;
  totalAbsences: number;
  consecutiveAbsences: number;
}

function parseDateToIso(raw?: string): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  const datePart = trimmed.split(/[T,\s]/)[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return datePart;
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(datePart)) {
    const [d, m, y] = datePart.split('/');
    return `${y}-${m}-${d}`;
  }
  const brMatch = trimmed.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (brMatch) return `${brMatch[3]}-${brMatch[2]}-${brMatch[1]}`;
  const isoMatch = trimmed.match(/(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  return '';
}

function formatDateBr(raw?: string): string {
  if (!raw) return '—';
  const iso = parseDateToIso(raw);
  if (iso) {
    const [y, m, d] = iso.split('-');
    return `${d}/${m}/${y}`;
  }
  return String(raw);
}

function sortOcorrenciasNewestFirst(list: OcorrenciaRecord[]): OcorrenciaRecord[] {
  return [...list].sort((a, b) => {
    const da = parseDateToIso(a.data);
    const db = parseDateToIso(b.data);
    if (da !== db) return db.localeCompare(da);
    return (b.id || '').localeCompare(a.id || '');
  });
}

export const ReportsDossiesTab: React.FC<ReportsDossiesTabProps> = ({
  students,
  classes,
  ocorrencias,
  tratativasFamilia,
  attendanceRecords,
  startDate,
  endDate,
  activeAcademicYear,
  schoolName,
  onOpenStudentDetail,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedClass, setSelectedClass] = useState<string>('TODAS');
  const [selectedTutor, setSelectedTutor] = useState<string>('TODOS');
  const [periodMode, setPeriodMode] = useState<'ano_todo' | 'periodo_filtro'>('ano_todo');
  const [onlyWithRecords, setOnlyWithRecords] = useState<boolean>(true);
  const [showAllRows, setShowAllRows] = useState<boolean>(false);
  const [dossieModal, setDossieModal] = useState<StudentDossierItem | null>(null);

  const schoolCalendar = useMemo(
    () => storageService.getSchoolCalendar(undefined, activeAcademicYear),
    [activeAcademicYear]
  );

  const classOptions = useMemo(() => {
    const set = new Set<string>();
    classes.forEach(c => {
      if (c.name) set.add(c.name.trim());
    });
    students.forEach(s => {
      if (s.className) set.add(s.className.trim());
    });
    ocorrencias.forEach(o => {
      if (o.turma) set.add(o.turma.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [classes, students, ocorrencias]);

  const tutorOptions = useMemo(() => {
    const set = new Set<string>();
    students.forEach(s => {
      const t = (s.tutor || '').trim();
      if (t && t.toLowerCase() !== 'sem tutor') set.add(t);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [students]);

  const inSelectedPeriod = (rawDate?: string): boolean => {
    if (periodMode === 'ano_todo') return true;
    const iso = parseDateToIso(rawDate);
    if (!iso) return false;
    return iso >= startDate && iso <= endDate;
  };

  const dossierItems = useMemo<StudentDossierItem[]>(() => {
    const byName = new Map<string, StudentDossierItem>();

    const getOrCreate = (
      nome: string,
      turmaFallback = '',
      tutorFallback = 'Sem Tutor',
      studentObj?: Student
    ): StudentDossierItem => {
      const key = nome.trim().toLowerCase();
      let item = byName.get(key);
      if (!item) {
        item = {
          key,
          nome: studentObj?.name || nome.trim(),
          turma: studentObj?.className || turmaFallback || '—',
          tutor: (studentObj?.tutor || tutorFallback || 'Sem Tutor').trim() || 'Sem Tutor',
          studentObj,
          ocorrencias: [],
          tratativas: [],
          historicoFrequencia: [],
          attendanceRate: studentObj?.attendanceRate ?? 100,
          totalAbsences: studentObj?.totalAbsences ?? 0,
          consecutiveAbsences: studentObj?.consecutiveAbsences ?? 0,
        };
        byName.set(key, item);
      } else {
        if (!item.studentObj && studentObj) {
          item.studentObj = studentObj;
          item.nome = studentObj.name;
          item.turma = studentObj.className || item.turma;
          item.tutor = (studentObj.tutor || item.tutor || 'Sem Tutor').trim() || 'Sem Tutor';
          item.attendanceRate = studentObj.attendanceRate ?? item.attendanceRate;
          item.totalAbsences = studentObj.totalAbsences ?? item.totalAbsences;
          item.consecutiveAbsences = studentObj.consecutiveAbsences ?? item.consecutiveAbsences;
        }
      }
      return item;
    };

    students.forEach(s => {
      if (!s.name) return;
      getOrCreate(s.name, s.className, s.tutor || 'Sem Tutor', s);
    });

    ocorrencias.forEach(oc => {
      if (!oc.estudante) return;
      if (!inSelectedPeriod(oc.data)) return;
      const item = getOrCreate(oc.estudante, oc.turma, oc.tutor || 'Sem Tutor');
      item.ocorrencias.push(oc);
    });

    tratativasFamilia.forEach(tr => {
      if (!tr.estudante) return;
      if (!inSelectedPeriod(tr.data)) return;
      const item = getOrCreate(tr.estudante, tr.turma || '');
      item.tratativas.push(tr);
    });

    // Indexa histórico de frequência por aluno
    const freqByStudentId = new Map<string, AttendanceRecord[]>();
    const freqByName = new Map<string, AttendanceRecord[]>();
    attendanceRecords.forEach(rec => {
      if (!inSelectedPeriod(rec.date)) return;
      if (rec.studentId) {
        const arr = freqByStudentId.get(rec.studentId) || [];
        arr.push(rec);
        freqByStudentId.set(rec.studentId, arr);
      }
      if (rec.studentName) {
        const nKey = rec.studentName.trim().toLowerCase();
        const arr = freqByName.get(nKey) || [];
        arr.push(rec);
        freqByName.set(nKey, arr);
      }
    });

    const list = Array.from(byName.values()).map(item => {
      const sortedOc = sortOcorrenciasNewestFirst(item.ocorrencias);
      const sortedTr = [...item.tratativas].sort((a, b) =>
        parseDateToIso(b.data).localeCompare(parseDateToIso(a.data))
      );

      const rawFreq =
        (item.studentObj?.id && freqByStudentId.get(item.studentObj.id)) ||
        freqByName.get(item.key) ||
        [];
      const sortedFreq = [...rawFreq].sort((a, b) => b.date.localeCompare(a.date));

      let totalAbsences = item.totalAbsences;
      let consecutiveAbsences = item.consecutiveAbsences;
      let attendanceRate = item.attendanceRate;

      if (sortedFreq.length > 0) {
        const isAbsence = (st: AttendanceRecord['status']) =>
          st === 'falta_injustificada' || st === 'falta_justificada' || st === 'atestado_medico';
        totalAbsences = sortedFreq.filter(r => isAbsence(r.status)).length;
        let cons = 0;
        for (const r of sortedFreq) {
          if (isAbsence(r.status)) cons++;
          else if (r.status === 'presente' || (r.status as string) === 'atraso') break;
        }
        consecutiveAbsences = cons;
        const denom = periodMode === 'periodo_filtro'
          ? Math.max(sortedFreq.length, 1)
          : Math.max(item.studentObj?.totalSchoolDays || sortedFreq.length || 46, 1);
        attendanceRate = Math.max(0, Math.min(100, Math.round(((denom - totalAbsences) / denom) * 100)));
      }

      return {
        ...item,
        ocorrencias: sortedOc,
        tratativas: sortedTr,
        historicoFrequencia: sortedFreq,
        attendanceRate,
        totalAbsences,
        consecutiveAbsences,
      };
    });

    return list.sort((a, b) => {
      if (b.ocorrencias.length !== a.ocorrencias.length) {
        return b.ocorrencias.length - a.ocorrencias.length;
      }
      return a.nome.localeCompare(b.nome, 'pt-BR');
    });
  }, [students, ocorrencias, tratativasFamilia, attendanceRecords, periodMode, startDate, endDate]);

  const filteredDossiers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dossierItems.filter(item => {
      if (selectedClass !== 'TODAS' && item.turma.trim() !== selectedClass) return false;
      if (selectedTutor !== 'TODOS') {
        if (selectedTutor === '__SEM_TUTOR__') {
          if (item.tutor && item.tutor.toLowerCase() !== 'sem tutor') return false;
        } else if (item.tutor.trim().toLowerCase() !== selectedTutor.toLowerCase()) {
          return false;
        }
      }
      if (onlyWithRecords && !q && item.ocorrencias.length === 0 && item.tratativas.length === 0) {
        return false;
      }
      if (q) {
        const matchBasic =
          item.nome.toLowerCase().includes(q) ||
          item.turma.toLowerCase().includes(q) ||
          item.tutor.toLowerCase().includes(q) ||
          (item.studentObj?.ra || '').toLowerCase().includes(q);
        const matchOc = item.ocorrencias.some(
          o =>
            (o.id || '').toLowerCase().includes(q) ||
            (o.ocorrencia || '').toLowerCase().includes(q) ||
            (o.professor || '').toLowerCase().includes(q)
        );
        if (!matchBasic && !matchOc) return false;
      }
      return true;
    });
  }, [dossierItems, searchQuery, selectedClass, selectedTutor, onlyWithRecords]);

  const kpis = useMemo(() => {
    let totalOc = 0;
    let totalTr = 0;
    let recurrentCount = 0;
    filteredDossiers.forEach(d => {
      totalOc += d.ocorrencias.length;
      totalTr += d.tratativas.length;
      if (d.ocorrencias.length >= 3) {
        const rec = evaluateStudentBimesterRecurrence({
          studentName: d.nome,
          registros: d.ocorrencias,
          calendar: schoolCalendar,
        });
        if (rec.isRecurrent) recurrentCount++;
      }
    });
    return {
      totalStudents: filteredDossiers.length,
      totalOc,
      totalTr,
      recurrentCount,
    };
  }, [filteredDossiers, schoolCalendar]);

  const visibleList = showAllRows ? filteredDossiers : filteredDossiers.slice(0, 25);

  const handleOpenDossieModal = (item: StudentDossierItem) => {
    void registrarAuditoria(
      'VISUALIZOU_DOSSIE',
      'relatorios',
      item.studentObj?.id || item.nome,
      `Abriu Dossiê Escolar e Disciplinar de ${item.nome} (${item.turma}) na Central de Relatórios (${item.ocorrencias.length} ocorrência(s), ${item.tratativas.length} tratativa(s)).`
    );
    setDossieModal(item);
  };

  return (
    <div className="space-y-5">
      {/* KPIs Consolidados */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500">Estudantes no Filtro</div>
          <div className="text-2xl font-black text-indigo-700 mt-1 tabular-nums">
            {kpis.totalStudents}
          </div>
          <div className="text-[11px] text-slate-500">Ano letivo {activeAcademicYear}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500">Ocorrências no Recorte</div>
          <div className="text-2xl font-black text-amber-700 mt-1 tabular-nums">{kpis.totalOc}</div>
          <div className="text-[11px] text-slate-500">
            {periodMode === 'ano_todo'
              ? `Ano integral ${activeAcademicYear}`
              : `${formatDateBr(startDate)} a ${formatDateBr(endDate)}`}
          </div>
        </div>
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 shadow-xs">
          <div className="text-xs font-bold text-rose-800">Reincidentes (3+ bim.)</div>
          <div className="text-2xl font-black text-rose-700 mt-1 tabular-nums">
            {kpis.recurrentCount}
          </div>
          <div className="text-[11px] text-rose-700">Prioridade de mediação familiar</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs">
          <div className="text-xs font-medium text-slate-500">Tratativas com a Família</div>
          <div className="text-2xl font-black text-emerald-700 mt-1 tabular-nums">
            {kpis.totalTr}
          </div>
          <div className="text-[11px] text-slate-500">Reuniões e termos registrados</div>
        </div>
      </div>

      {/* Barra de Filtros: Estudante, Turma, Tutor e Período */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-indigo-600" />
            <h3 className="text-sm font-extrabold text-slate-900">
              Consulta de Dossiês Escolares e Disciplinares
            </h3>
          </div>
          <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs font-bold">
            <button
              type="button"
              onClick={() => setPeriodMode('ano_todo')}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                periodMode === 'ano_todo'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Ano todo ({activeAcademicYear})
            </button>
            <button
              type="button"
              onClick={() => setPeriodMode('periodo_filtro')}
              className={`px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                periodMode === 'periodo_filtro'
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Período ({formatDateBr(startDate)} – {formatDateBr(endDate)})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-5 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Buscar estudante, RA, turma, tutor ou código OC-..."
              className="w-full pl-9 pr-3 py-2.5 text-xs border border-slate-300 rounded-xl bg-slate-50 focus:bg-white focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
            />
          </div>

          <div className="md:col-span-3">
            <select
              value={selectedClass}
              onChange={e => setSelectedClass(e.target.value)}
              className="w-full px-3 py-2.5 text-xs font-semibold border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
            >
              <option value="TODAS">Todas as turmas ({classOptions.length})</option>
              {classOptions.map(c => (
                <option key={c} value={c}>
                  Turma: {c}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-4">
            <select
              value={selectedTutor}
              onChange={e => setSelectedTutor(e.target.value)}
              className="w-full px-3 py-2.5 text-xs font-semibold border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
            >
              <option value="TODOS">Todos os tutores</option>
              <option value="__SEM_TUTOR__">Sem tutor vinculado</option>
              {tutorOptions.map(t => (
                <option key={t} value={t}>
                  Tutor(a): {t}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
          <label className="inline-flex items-center gap-2 text-slate-600 font-medium cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyWithRecords}
              onChange={e => setOnlyWithRecords(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span>Exibir apenas estudantes com ocorrências ou tratativas registradas</span>
          </label>
          {(searchQuery || selectedClass !== 'TODAS' || selectedTutor !== 'TODOS') && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSelectedClass('TODAS');
                setSelectedTutor('TODOS');
              }}
              className="text-indigo-600 hover:text-indigo-800 font-bold cursor-pointer"
            >
              Limpar filtros
            </button>
          )}
        </div>
      </div>

      {/* Lista de Dossiês */}
      {visibleList.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-slate-500 space-y-2">
          <Inbox className="w-9 h-9 mx-auto text-slate-300" />
          <p className="text-sm font-bold text-slate-700">Nenhum estudante encontrado.</p>
          <p className="text-xs text-slate-400">
            Ajuste os filtros de turma, tutor, período ou desmarque a opção de apenas estudantes com registros.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {visibleList.map(item => {
            const rec = evaluateStudentBimesterRecurrence({
              studentName: item.nome,
              registros: item.ocorrencias,
              calendar: schoolCalendar,
            });
            return (
              <div
                key={item.key}
                className="bg-white rounded-2xl shadow-xs border border-slate-200 overflow-hidden"
              >
                <div className="bg-slate-50/90 p-4 border-b border-slate-200 flex flex-wrap justify-between items-center gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm sm:text-base font-extrabold text-slate-900">
                        {item.nome}
                      </h4>
                      <span className="bg-indigo-100 text-indigo-800 text-xs px-2 py-0.5 rounded-md font-bold">
                        {item.turma}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-bold border ${
                          item.attendanceRate >= 75
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                        }`}
                      >
                        Freq: {item.attendanceRate.toFixed(0)}% ({item.totalAbsences} faltas)
                      </span>
                      {rec.isRecurrent && (
                        <span className="inline-flex items-center gap-1 bg-rose-100 text-rose-800 border border-rose-300 text-[11px] px-2 py-0.5 rounded-md font-extrabold">
                          <AlertTriangle className="w-3 h-3 text-rose-600 shrink-0" />
                          <span>
                            Reincidência no {rec.bimesterName} ({rec.countInBimester} reg.)
                          </span>
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      Tutor(a): <strong>{item.tutor}</strong> •{' '}
                      <strong>{item.ocorrencias.length}</strong> ocorrência(s) •{' '}
                      <strong>{item.tratativas.length}</strong> tratativa(s) com família
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {onOpenStudentDetail && item.studentObj && (
                      <button
                        type="button"
                        onClick={() => onOpenStudentDetail(item.studentObj!.id)}
                        className="px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Ficha 360º</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleOpenDossieModal(item)}
                      className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      <span>Dossiê PDF / Imprimir</span>
                    </button>
                  </div>
                </div>

                {(item.ocorrencias.length > 0 || item.tratativas.length > 0) && (
                  <div className="p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
                    <div>
                      <h5 className="font-bold text-xs text-slate-700 border-b border-slate-200 pb-1.5 mb-2">
                        Ocorrências ({item.ocorrencias.length})
                      </h5>
                      {item.ocorrencias.length === 0 ? (
                        <p className="text-xs text-slate-400 italic">
                          Sem ocorrências no período selecionado.
                        </p>
                      ) : (
                        <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                          {item.ocorrencias.map(o => (
                            <div
                              key={o.id}
                              className="bg-slate-50 p-2.5 rounded-xl border border-slate-200 text-xs"
                            >
                              <div className="flex justify-between font-bold text-slate-600 mb-0.5">
                                <span>
                                  {formatDateBr(o.data)} · {o.aula}
                                </span>
                                <span
                                  className={
                                    o.status === 'Resolvido'
                                      ? 'text-emerald-700'
                                      : 'text-amber-700'
                                  }
                                >
                                  {o.status}
                                </span>
                              </div>
                              <p className="font-semibold text-slate-900">{o.ocorrencia}</p>
                              <p className="text-[11px] text-slate-500">
                                Prof. {o.professor} · Medida: {o.medida}
                              </p>
                              {o.mediacao && (
                                <p className="mt-1 text-[11px] bg-indigo-50 text-indigo-950 p-1.5 rounded-lg border border-indigo-100">
                                  <strong>Parecer:</strong> {o.mediacao}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <h5 className="font-bold text-xs text-indigo-900 border-b border-indigo-200 pb-1.5 mb-2 flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5 text-indigo-600" />
                        <span>Tratativas com a Família ({item.tratativas.length})</span>
                      </h5>
                      {item.tratativas.length === 0 ? (
                        <p className="text-xs text-slate-400 italic">
                          Nenhuma reunião com a família registrada no período.
                        </p>
                      ) : (
                        <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                          {item.tratativas.map((t, idx) => (
                            <div
                              key={t.id || idx}
                              className="bg-indigo-50/50 p-2.5 rounded-xl border border-indigo-100 text-xs"
                            >
                              <p className="font-bold text-indigo-900">
                                {formatDateBr(t.data)}
                                {t.horario ? ` às ${t.horario}` : ''} — Mediador(a): {t.mediador}
                              </p>
                              <p className="text-slate-700 mt-1 whitespace-pre-line">
                                {t.tratativa}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {filteredDossiers.length > 25 && (
            <div className="text-center pt-1">
              <button
                type="button"
                onClick={() => setShowAllRows(prev => !prev)}
                className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
              >
                {showAllRows
                  ? 'Mostrar apenas os 25 primeiros'
                  : `Exibir todos os ${filteredDossiers.length} estudantes`}
              </button>
            </div>
          )}
        </div>
      )}

      {/* MODAL OFICIAL DE DOSSIÊ IMPRIMÍVEL */}
      {dossieModal && (
        <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in fade-in">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between shrink-0 print:hidden">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="w-5 h-5 text-indigo-400 shrink-0" />
                <h3 className="font-bold text-sm truncate">
                  Dossiê Oficial e Termo de Acompanhamento — {dossieModal.nome}
                </h3>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    void registrarAuditoria(
                      'EXPORTOU_PDF',
                      'relatorios',
                      dossieModal.studentObj?.id || dossieModal.nome,
                      `Impressão/Exportação em PDF do Dossiê Escolar e Disciplinar de ${dossieModal.nome} (${dossieModal.turma}).`
                    );
                    window.print();
                  }}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Imprimir / PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDossieModal(null)}
                  className="text-slate-400 hover:text-white p-1 cursor-pointer"
                  aria-label="Fechar dossiê"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-6 text-slate-800 text-xs">
              <div className="text-center border-b border-indigo-200 pb-4">
                <h2 className="text-lg font-black text-indigo-950 uppercase tracking-tight">
                  Dossiê e Termo de Acompanhamento Escolar e Disciplinar
                </h2>
                <p className="text-xs text-slate-500 mt-1">
                  {schoolName ? `${schoolName} · ` : ''}Ano Letivo {activeAcademicYear} ·{' '}
                  {periodMode === 'ano_todo'
                    ? 'Histórico Anual'
                    : `Período de ${formatDateBr(startDate)} a ${formatDateBr(endDate)}`}
                </p>
              </div>

              <div className="bg-indigo-50/60 p-4 rounded-xl border border-indigo-100 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-base font-extrabold text-indigo-950">{dossieModal.nome}</h3>
                    {(() => {
                      const recDossie = evaluateStudentBimesterRecurrence({
                        studentName: dossieModal.nome,
                        registros: dossieModal.ocorrencias,
                        calendar: schoolCalendar,
                      });
                      if (!recDossie.isRecurrent) return null;
                      return (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300 text-[11px] font-extrabold">
                          <AlertTriangle className="w-3 h-3 text-rose-600" />
                          <span>
                            Reincidência no {recDossie.bimesterName} ({recDossie.countInBimester} registros)
                          </span>
                        </span>
                      );
                    })()}
                  </div>
                  <p className="text-slate-600 text-xs mt-0.5">
                    Professor(a) Tutor(a): <strong>{dossieModal.tutor || 'Não informado'}</strong>
                  </p>
                  {dossieModal.studentObj?.guardianName && (
                    <p className="text-slate-600 text-xs mt-0.5">
                      Responsável: <strong>{dossieModal.studentObj.guardianName}</strong> (
                      {dossieModal.studentObj.guardianRelationship || 'Família'})
                    </p>
                  )}
                </div>
                <div className="flex flex-col items-end gap-1">
                  <span className="font-bold text-indigo-700 bg-white px-3 py-1 rounded-lg border border-indigo-200">
                    Turma: {dossieModal.turma}
                  </span>
                  {dossieModal.studentObj && (
                    <span className="text-[11px] font-medium text-slate-500">
                      RA: {dossieModal.studentObj.ra || dossieModal.studentObj.id}
                    </span>
                  )}
                </div>
              </div>

              {/* Seção 1: Frequência */}
              <div>
                <div className="flex flex-wrap justify-between items-center gap-2 border-b border-slate-300 pb-1 mb-2">
                  <h4 className="font-bold text-slate-900 text-xs uppercase tracking-wide flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-indigo-600" />
                    <span>1. Relatório de Frequência Escolar & Assiduidade</span>
                  </h4>
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                        dossieModal.attendanceRate >= 75
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-rose-100 text-rose-800'
                      }`}
                    >
                      Frequência: {dossieModal.attendanceRate.toFixed(1)}%
                    </span>
                    <span className="text-[11px] text-slate-500 font-medium">
                      (Faltas: {dossieModal.consecutiveAbsences} consec. / {dossieModal.totalAbsences}{' '}
                      total)
                    </span>
                  </div>
                </div>

                {dossieModal.historicoFrequencia.length === 0 ? (
                  <p className="text-slate-500 italic p-3 bg-slate-50 rounded-xl border border-slate-200">
                    Nenhum registro detalhado de frequência localizado para o recorte selecionado.
                  </p>
                ) : (
                  <div className="border border-slate-300 rounded-xl overflow-x-auto">
                    <table className="w-full border-collapse text-xs">
                      <thead>
                        <tr className="bg-slate-100 text-slate-700">
                          <th className="p-2 border-b border-r border-slate-300 text-left w-24">Data</th>
                          <th className="p-2 border-b border-r border-slate-300 text-center w-28">Status</th>
                          <th className="p-2 border-b border-r border-slate-300 text-left w-36">Lançado Por</th>
                          <th className="p-2 border-b border-slate-300 text-left">Justificativa / Motivo</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dossieModal.historicoFrequencia.slice(0, 15).map((att, i) => (
                          <tr key={att.id || i} className="border-b border-slate-200">
                            <td className="p-2 border-r border-slate-300 font-semibold">
                              {formatDateBr(att.date)}
                            </td>
                            <td className="p-2 border-r border-slate-300 text-center">
                              <span
                                className={`px-2 py-0.5 rounded font-bold text-[10px] uppercase ${
                                  att.status === 'presente'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : att.status === 'atestado_medico'
                                    ? 'bg-cyan-100 text-cyan-800'
                                    : att.status === 'falta_justificada'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-rose-100 text-rose-800'
                                }`}
                              >
                                {att.status === 'presente'
                                  ? 'Presente'
                                  : att.status === 'atestado_medico'
                                  ? 'Atestado'
                                  : att.status === 'falta_justificada'
                                  ? 'Justificada'
                                  : 'Ausente'}
                              </span>
                            </td>
                            <td className="p-2 border-r border-slate-300 text-slate-600">
                              {att.recordedBy || 'Docente'}
                            </td>
                            <td className="p-2 text-slate-700 italic">
                              {att.status === 'atestado_medico' ? (
                                <span className="font-semibold text-cyan-900 not-italic">
                                  {att.medicalCertificate ||
                                    att.justification ||
                                    'Atestado médico homologado'}
                                </span>
                              ) : (
                                att.justification || '—'
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Seção 2: Ocorrências */}
              <div>
                <h4 className="font-bold text-slate-900 border-b border-slate-300 pb-1 mb-2 text-xs uppercase tracking-wide">
                  2. Resumo de Ocorrências Registradas ({dossieModal.ocorrencias.length})
                </h4>
                {dossieModal.ocorrencias.length === 0 ? (
                  <p className="text-slate-500 italic p-3 bg-slate-50 rounded-xl border border-slate-200">
                    O estudante não possui ocorrências disciplinares no recorte selecionado.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                  <table className="w-full border-collapse border border-slate-300 text-xs">
                    <thead>
                      <tr className="bg-slate-100 text-slate-700">
                        <th className="border border-slate-300 p-2 text-left w-20">Data / Aula</th>
                        <th className="border border-slate-300 p-2 text-left w-28">Professor</th>
                        <th className="border border-slate-300 p-2 text-left">
                          Infração, Medida e Relato
                        </th>
                        <th className="border border-slate-300 p-2 text-center w-20">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dossieModal.ocorrencias.map(o => (
                        <tr key={o.id} className="border-b border-slate-200">
                          <td className="border border-slate-300 p-2 align-top">
                            {formatDateBr(o.data)}
                            <br />
                            <small className="text-slate-500">{o.aula}</small>
                          </td>
                          <td className="border border-slate-300 p-2 align-top font-semibold">
                            {o.professor}
                          </td>
                          <td className="border border-slate-300 p-2 align-top">
                            <strong>{o.ocorrencia}</strong>
                            <br />
                            <small className="text-slate-600">Medida: {o.medida}</small>
                            {o.descricao && (
                              <div className="mt-1 p-1.5 bg-slate-50 border-l-2 border-slate-400 italic text-[11px]">
                                Relato: {o.descricao}
                              </div>
                            )}
                            {o.mediacao && (
                              <div className="mt-1 p-1.5 bg-indigo-50 border-l-2 border-indigo-500 text-indigo-950 text-[11px]">
                                <strong>Parecer Gestão:</strong> {o.mediacao}
                              </div>
                            )}
                          </td>
                          <td className="border border-slate-300 p-2 align-top text-center font-bold text-[11px]">
                            {o.status}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  </div>
                )}
              </div>

              {/* Seção 3: Tratativas com a Família */}
              <div>
                <h4 className="font-bold text-slate-900 border-b border-slate-300 pb-1 mb-2 text-xs uppercase tracking-wide">
                  3. Tratativas e Acordos Firmados em Reunião com a Família (
                  {dossieModal.tratativas.length})
                </h4>
                {dossieModal.tratativas.length === 0 ? (
                  <p className="text-slate-500 italic p-3 bg-slate-50 rounded-xl border border-slate-200">
                    Nenhuma reunião ou acordo oficializado no sistema para o recorte selecionado.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {dossieModal.tratativas.map((t, i) => (
                      <div
                        key={t.id || i}
                        className="p-3 bg-slate-50 border-l-4 border-indigo-500 text-xs rounded-r-lg"
                      >
                        <strong>
                          {formatDateBr(t.data)}
                          {t.horario ? ` às ${t.horario}` : ''} — Mediador(a): {t.mediador}
                        </strong>
                        {t.participantes && (
                          <p className="text-[11px] text-slate-600 mt-0.5">
                            Participantes: {t.participantes}
                          </p>
                        )}
                        <p className="mt-1 whitespace-pre-line text-slate-700">{t.tratativa}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Termo de Ciência */}
              <div className="p-3 bg-amber-50 border border-dashed border-amber-300 rounded-xl text-[11px] text-justify leading-relaxed text-amber-950">
                <strong>TERMO DE CIÊNCIA E COMPROMISSO:</strong> Pelo presente termo, nós,
                responsáveis legais e o(a) estudante acima identificado, declaramos total ciência do
                histórico escolar de frequência e disciplina, bem como concordamos expressamente com
                as diretrizes e acordos firmados com a equipe gestora da escola em reunião. Assumimos
                o compromisso mútuo de cooperar ativamente para a melhoria contínua da assiduidade e
                convivência.
              </div>

              {/* Assinaturas */}
              <div className="pt-6 grid grid-cols-2 gap-8 text-center text-xs">
                <div>
                  <div className="border-b border-slate-600 mb-1 h-8" />
                  <p className="font-bold text-slate-800">Gestão Escolar / Mediação</p>
                  <span className="text-[10px] text-slate-500">Carimbo e Assinatura</span>
                </div>
                <div>
                  <div className="border-b border-slate-600 mb-1 h-8" />
                  <p className="font-bold text-slate-800">Responsável Legal</p>
                  <span className="text-[10px] text-slate-500">
                    Assinatura (Parentesco: __________)
                  </span>
                </div>
                <div className="col-span-2 max-w-xs mx-auto w-full pt-4">
                  <div className="border-b border-slate-600 mb-1 h-8" />
                  <p className="font-bold text-slate-800">Estudante</p>
                  <span className="text-[10px] text-slate-500">Assinatura do(a) Aluno(a)</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
