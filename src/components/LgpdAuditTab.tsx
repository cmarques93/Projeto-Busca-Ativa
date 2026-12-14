import React, { useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck,
  Search,
  RefreshCw,
  FileDown,
  Lock,
  UserCheck,
  Calendar,
  Filter,
  Building2,
  AlertTriangle,
  FileText,
  X,
  Download,
} from 'lucide-react';
import { InfoTooltip } from './InfoTooltip';
import type {
  AttendanceRecord,
  GateRecord,
  InterventionCase,
  ParentAlert,
  School,
  Student,
  UserSession,
} from '../types';
import type { OcorrenciaRecord, TratativaFamilia } from '../data/ocorrenciasDefaults';
import {
  AuditLogEntry,
  fetchAuditLogs,
  registrarAuditoria,
} from '../lib/auditService';
import { isDemoModeActive } from '../lib/demoSimulationStore';
import {
  exportLgpdStudentTransparencyPDF,
  formatDateTimeBr,
  parseAnyDateIso,
} from '../utils/executiveReportsExport';

interface LgpdAuditTabProps {
  currentUser?: UserSession | null;
  currentSchool?: School | null;
  schools?: School[];
  activeAcademicYear: number;
  students: Student[];
  attendanceRecords: AttendanceRecord[];
  gateRecords: GateRecord[];
  ocorrencias: OcorrenciaRecord[];
  tratativasFamilia: TratativaFamilia[];
  alerts: ParentAlert[];
  interventions: InterventionCase[];
}

function normalizeText(raw?: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function canAccessLgpdAudit(user?: UserSession | null): boolean {
  if (!user) return false;
  return (
    user.role === 'super_admin' ||
    user.role === 'admin_escola' ||
    user.role === 'admin' ||
    user.isUniversal === true
  );
}

const ACTION_TONE = (acao: string): string => {
  const up = String(acao || '').toUpperCase();
  if (up.includes('LGPD') || up.includes('EXPORTOU')) return 'bg-indigo-50 text-indigo-800 border-indigo-200';
  if (up.includes('EDITOU') || up.includes('VALIDOU') || up.includes('AJUSTE'))
    return 'bg-amber-50 text-amber-800 border-amber-200';
  if (up.includes('CONSELHO') || up.includes('VULNERABILIDADE') || up.includes('ATESTADO'))
    return 'bg-rose-50 text-rose-800 border-rose-200';
  if (up.includes('SESSAO') || up.includes('LOGIN')) return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  return 'bg-slate-100 text-slate-700 border-slate-200';
};

const ROLE_LABELS: Record<string, string> = {
  super_admin: 'Master SaaS',
  admin_escola: 'Admin Escola',
  admin: 'Admin Escola',
  gestao_paac: 'Gestão / PAAC',
  aoe: 'AOE / Secretaria',
  professor: 'Professor',
};

export const LgpdAuditTab: React.FC<LgpdAuditTabProps> = ({
  currentUser,
  currentSchool,
  schools = [],
  activeAcademicYear,
  students,
  attendanceRecords,
  gateRecords,
  ocorrencias,
  tratativasFamilia,
  alerts,
  interventions,
}) => {
  const allowed = canAccessLgpdAudit(currentUser);
  const isSuperAdmin =
    currentUser?.role === 'super_admin' || currentUser?.isUniversal === true;
  const demoMode = isDemoModeActive();

  const lockedSchoolId = currentSchool?.id || currentUser?.schoolId || '';
  const [selectedSchoolFilter, setSelectedSchoolFilter] = useState<string>(
    isSuperAdmin ? '__ALL__' : lockedSchoolId
  );

  // Filtros de auditoria
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string>('');
  const [dateFrom, setDateFrom] = useState<string>('');
  const [dateTo, setDateTo] = useState<string>('');
  const [userSearch, setUserSearch] = useState<string>('');
  const [moduleFilter, setModuleFilter] = useState<string>('todos');
  const [actionFilter, setActionFilter] = useState<string>('todos');

  // Relatório de Transparência LGPD por Estudante
  const [studentQuery, setStudentQuery] = useState<string>('');
  const [selectedStudentId, setSelectedStudentId] = useState<string>('');
  const [lgpdFeedback, setLgpdFeedback] = useState<string>('');

  useEffect(() => {
    if (!isSuperAdmin && lockedSchoolId) {
      setSelectedSchoolFilter(lockedSchoolId);
    }
  }, [isSuperAdmin, lockedSchoolId]);

  const loadLogs = async () => {
    if (!allowed) return;
    setIsLoadingLogs(true);
    setLoadError('');
    try {
      const result = await fetchAuditLogs({
        schoolId: isSuperAdmin ? selectedSchoolFilter : lockedSchoolId,
        isSuperAdmin,
        maxResults: 500,
      });
      setLogs(result);
    } catch (err: any) {
      setLoadError(
        err?.message || 'Não foi possível consultar os registros de auditoria no momento.'
      );
    } finally {
      setIsLoadingLogs(false);
    }
  };

  useEffect(() => {
    loadLogs();
  }, [allowed, isSuperAdmin, selectedSchoolFilter, lockedSchoolId]);

  const schoolNameMap = useMemo(() => {
    const map = new Map<string, string>();
    schools.forEach(sc => map.set(sc.id, sc.name));
    if (currentSchool?.id) map.set(currentSchool.id, currentSchool.name);
    return map;
  }, [schools, currentSchool]);

  const uniqueModules = useMemo(() => {
    const set = new Set<string>();
    logs.forEach(l => {
      if (l.modulo) set.add(l.modulo);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [logs]);

  const uniqueActions = useMemo(() => {
    const set = new Set<string>();
    logs.forEach(l => {
      if (l.acao) set.add(l.acao);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const qUser = normalizeText(userSearch);
    return logs.filter(entry => {
      if (moduleFilter !== 'todos' && entry.modulo !== moduleFilter) return false;
      if (actionFilter !== 'todos' && entry.acao !== actionFilter) return false;
      if (qUser) {
        const hay = normalizeText(
          `${entry.userEmail} ${entry.userRole} ${entry.userId} ${entry.detalhes} ${entry.registroId}`
        );
        if (!hay.includes(qUser)) return false;
      }
      if (dateFrom || dateTo) {
        const iso = parseAnyDateIso(entry.timestampIso);
        if (!iso) return false;
        if (dateFrom && iso < dateFrom) return false;
        if (dateTo && iso > dateTo) return false;
      }
      return true;
    });
  }, [logs, moduleFilter, actionFilter, userSearch, dateFrom, dateTo]);

  // Busca e prévia do estudante para Relatório de Transparência LGPD
  const matchingStudents = useMemo(() => {
    const q = normalizeText(studentQuery);
    const list = [...students].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    if (!q) return list.slice(0, 40);
    return list
      .filter(s => {
        const hay = normalizeText(`${s.name} ${s.ra} ${s.className} ${s.guardianName}`);
        return hay.includes(q);
      })
      .slice(0, 40);
  }, [students, studentQuery]);

  const selectedStudent = useMemo(
    () => students.find(s => s.id === selectedStudentId) || null,
    [students, selectedStudentId]
  );

  const selectedStudentSummary = useMemo(() => {
    if (!selectedStudent) return null;
    const stuKey = normalizeText(selectedStudent.name);
    const attCount = attendanceRecords.filter(r => r.studentId === selectedStudent.id).length;
    const gateCount = gateRecords.filter(
      g => g.studentId === selectedStudent.id || normalizeText(g.studentName) === stuKey
    ).length;
    const ocorrCount = ocorrencias.filter(o => normalizeText(o.estudante) === stuKey).length;
    const tratCount = tratativasFamilia.filter(t => normalizeText(t.estudante) === stuKey).length;
    const alertCount = alerts.filter(a => a.studentId === selectedStudent.id).length;
    const caseCount = interventions.filter(c => c.studentId === selectedStudent.id).length;
    return { attCount, gateCount, ocorrCount, tratCount, alertCount, caseCount };
  }, [
    selectedStudent,
    attendanceRecords,
    gateRecords,
    ocorrencias,
    tratativasFamilia,
    alerts,
    interventions,
  ]);

  const handleGenerateLgpdStudentPdf = async () => {
    if (!selectedStudent) return;
    exportLgpdStudentTransparencyPDF({
      student: selectedStudent,
      school: currentSchool,
      academicYear: activeAcademicYear,
      operator: currentUser,
      attendanceRecords,
      gateRecords,
      ocorrencias,
      tratativasFamilia,
      alerts,
      interventions,
    });
    await registrarAuditoria(
      'EXPORTOU_LGPD_TITULAR',
      'auditoria_lgpd',
      selectedStudent.id,
      `Geração do Relatório de Transparência LGPD (Art. 18) para o estudante ${selectedStudent.name} (RA: ${selectedStudent.ra || '-'}, Turma: ${selectedStudent.className}) — Ano Letivo ${activeAcademicYear}.`,
      { schoolId: currentSchool?.id }
    );
    setLgpdFeedback(
      `PDF de Transparência LGPD gerado para ${selectedStudent.name} e registrado na trilha de auditoria.`
    );
    setTimeout(() => setLgpdFeedback(''), 6000);
    loadLogs();
  };

  const handleExportAuditCsv = () => {
    const sep = ';';
    const esc = (v: unknown) => `"${String(v ?? '').replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;
    const headers = [
      'Data/Hora',
      'Unidade Escolar',
      'E-mail Usuário',
      'Perfil',
      'Módulo',
      'Ação',
      'ID Registro',
      'Detalhes',
    ];
    const lines = [
      headers.map(esc).join(sep),
      ...filteredLogs.map(l =>
        [
          formatDateTimeBr(l.timestampIso),
          schoolNameMap.get(l.schoolId) || l.schoolId,
          l.userEmail,
          ROLE_LABELS[l.userRole] || l.userRole,
          l.modulo,
          l.acao,
          l.registroId,
          l.detalhes,
        ]
          .map(esc)
          .join(sep)
      ),
    ];
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Auditoria_LGPD_${activeAcademicYear}_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    void registrarAuditoria(
      'EXPORTOU_EXCEL',
      'auditoria_lgpd',
      `audit_csv_${Date.now()}`,
      `Exportação CSV da trilha de auditoria LGPD (${filteredLogs.length} registro(s) filtrados).`,
      { schoolId: currentSchool?.id }
    );
  };

  if (!allowed) {
    return (
      <div className="bg-rose-50 border border-rose-200 rounded-xl p-6 text-center space-y-2">
        <Lock className="w-8 h-8 text-rose-600 mx-auto" />
        <h3 className="text-sm font-bold text-rose-900">Acesso Restrito — Auditoria & Conformidade LGPD</h3>
        <p className="text-xs text-rose-800 max-w-md mx-auto">
          Este painel é exclusivo para os perfis <strong>Administrador da Unidade Escolar</strong> e{' '}
          <strong>Master Global</strong>, em conformidade com a Lei nº 13.709/2018 (LGPD).
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Cabeçalho de Auditoria LGPD */}
      <div className="bg-slate-900 text-white rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border border-slate-800">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-indigo-600/30 border border-indigo-400/40 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-indigo-300" />
          </div>
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <h3 className="text-sm sm:text-base font-bold tracking-tight">
              Auditoria LGPD
            </h3>
            <InfoTooltip
              title="Auditoria & Conformidade LGPD"
              content={
                isSuperAdmin
                  ? 'Trilha imutável (Lei nº 13.709/2018): filtre os registros de audit_logs por escola ou de forma global.'
                  : `Trilha imutável (Lei nº 13.709/2018) restrita à unidade ${currentSchool?.name || lockedSchoolId}.`
              }
            />
            {demoMode && (
              <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-amber-500/20 text-amber-200 border border-amber-400/30">
                Simulação 2027
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportAuditCsv}
            disabled={filteredLogs.length === 0}
            className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white border border-white/15 text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>CSV ({filteredLogs.length})</span>
          </button>
          <button
            type="button"
            onClick={loadLogs}
            disabled={isLoadingLogs}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingLogs ? 'animate-spin' : ''}`} />
            <span>Atualizar</span>
          </button>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* BLOCO A: RELATÓRIO DE TRANSPARÊNCIA LGPD POR ESTUDANTE (ART. 18)      */}
      {/* ===================================================================== */}
      <div className="bg-white border border-indigo-200 rounded-xl p-5 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-indigo-600 shrink-0" />
            <h4 className="text-sm font-bold text-slate-900">
              Transparência por Estudante
            </h4>
            <InfoTooltip
              title="Relatório de Transparência LGPD (Art. 18)"
              content="Quando um responsável legal solicitar acesso aos dados armazenados, selecione o estudante abaixo para emitir o PDF consolidado (cadastro, frequência, entradas e saídas, ocorrências, mediações e busca ativa)."
            />
          </div>
          <span className="text-xs font-semibold text-indigo-700 tabular-nums">
            {activeAcademicYear}
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          <div className="lg:col-span-6 space-y-2">
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-600">
              1. Localizar Estudante da Unidade ({students.length} cadastrados)
            </label>
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={studentQuery}
                onChange={e => setStudentQuery(e.target.value)}
                placeholder="Digite nome do estudante, RA, turma ou responsável..."
                className="w-full pl-9 pr-8 py-2 rounded-lg border border-slate-300 text-xs focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none"
              />
              {studentQuery && (
                <button
                  type="button"
                  onClick={() => setStudentQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <select
              value={selectedStudentId}
              onChange={e => setSelectedStudentId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-medium text-slate-800 focus:ring-2 focus:ring-indigo-500 outline-none"
            >
              <option value="">-- Selecione um estudante para gerar o relatório LGPD --</option>
              {matchingStudents.map(stu => (
                <option key={stu.id} value={stu.id}>
                  {stu.name} — {stu.className} (RA: {stu.ra || '-'})
                  {stu.status === 'transferido' ? ' [Transferido]' : ''}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-6">
            {selectedStudent && selectedStudentSummary ? (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-extrabold text-slate-900">{selectedStudent.name}</div>
                    <div className="text-[11px] text-slate-600">
                      Turma: <strong>{selectedStudent.className}</strong> • RA:{' '}
                      <span className="font-mono">{selectedStudent.ra || '-'}</span> • Responsável:{' '}
                      <strong>{selectedStudent.guardianName || 'Não informado'}</strong>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div className="bg-white border border-slate-200 rounded-lg p-2">
                    <div className="text-sm font-extrabold text-indigo-700">
                      {selectedStudentSummary.attCount}
                    </div>
                    <div className="text-[10px] text-slate-500 font-semibold">Frequências</div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-2">
                    <div className="text-sm font-extrabold text-sky-700">
                      {selectedStudentSummary.gateCount}
                    </div>
                    <div className="text-[10px] text-slate-500 font-semibold">Entradas &amp; Saídas</div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-2">
                    <div className="text-sm font-extrabold text-amber-700">
                      {selectedStudentSummary.ocorrCount + selectedStudentSummary.tratCount}
                    </div>
                    <div className="text-[10px] text-slate-500 font-semibold">Ocorr. / Med.</div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-lg p-2">
                    <div className="text-sm font-extrabold text-emerald-700">
                      {selectedStudentSummary.alertCount + selectedStudentSummary.caseCount}
                    </div>
                    <div className="text-[10px] text-slate-500 font-semibold">Busca Ativa</div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleGenerateLgpdStudentPdf}
                  className="w-full py-2.5 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-xs"
                >
                  <FileDown className="w-4 h-4" />
                  <span>Gerar PDF de Transparência LGPD (Titular)</span>
                </button>
              </div>
            ) : (
              <div className="h-full min-h-[112px] rounded-xl border border-dashed border-slate-300 bg-slate-50/70 flex flex-col items-center justify-center p-4 text-center">
                <FileText className="w-6 h-6 text-slate-400 mb-1" />
                <p className="text-xs font-semibold text-slate-600">
                  Selecione um estudante ao lado para visualizar o resumo dos registros armazenados e emitir o PDF oficial LGPD.
                </p>
              </div>
            )}
          </div>
        </div>

        {lgpdFeedback && (
          <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-semibold flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{lgpdFeedback}</span>
          </div>
        )}
      </div>

      {/* ===================================================================== */}
      {/* BLOCO B: VISOR DA TRILHA IMUTÁVEL DE AUDITORIA (audit_logs)           */}
      {/* ===================================================================== */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-200 bg-slate-50/70 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Filter className="w-4 h-4 text-slate-600" />
              <h4 className="text-sm font-extrabold text-slate-900">
                Registros da Coleção Imutável <code className="text-xs bg-slate-200/70 px-1.5 py-0.5 rounded">audit_logs</code>
              </h4>
            </div>
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <span>
                Exibindo <strong className="text-slate-900">{filteredLogs.length}</strong> de {logs.length} registro(s)
              </span>
              {(dateFrom || dateTo || userSearch || moduleFilter !== 'todos' || actionFilter !== 'todos') && (
                <button
                  type="button"
                  onClick={() => {
                    setDateFrom('');
                    setDateTo('');
                    setUserSearch('');
                    setModuleFilter('todos');
                    setActionFilter('todos');
                  }}
                  className="text-indigo-700 hover:underline font-bold cursor-pointer"
                >
                  Limpar filtros
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
            {isSuperAdmin && (
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                  Unidade Escolar
                </label>
                <div className="relative">
                  <Building2 className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <select
                    value={selectedSchoolFilter}
                    onChange={e => setSelectedSchoolFilter(e.target.value)}
                    className="w-full pl-8 pr-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
                  >
                    <option value="__ALL__">Todas as Unidades</option>
                    {schools.map(sc => (
                      <option key={sc.id} value={sc.id}>
                        {sc.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}

            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Data Inicial
              </label>
              <div className="relative">
                <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="date"
                  value={dateFrom}
                  onChange={e => setDateFrom(e.target.value)}
                  className="w-full pl-8 pr-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Data Final
              </label>
              <div className="relative">
                <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="date"
                  value={dateTo}
                  onChange={e => setDateTo(e.target.value)}
                  className="w-full pl-8 pr-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
                />
              </div>
            </div>

            <div className={isSuperAdmin ? '' : 'lg:col-span-2'}>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Usuário / Operador / Busca
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={userSearch}
                  onChange={e => setUserSearch(e.target.value)}
                  placeholder="E-mail, nome ou ID..."
                  className="w-full pl-8 pr-2 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
                />
              </div>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Módulo
              </label>
              <select
                value={moduleFilter}
                onChange={e => setModuleFilter(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
              >
                <option value="todos">Todos os módulos</option>
                {uniqueModules.map(m => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                Ação
              </label>
              <select
                value={actionFilter}
                onChange={e => setActionFilter(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
              >
                <option value="todos">Todas as ações</option>
                {uniqueActions.map(a => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {loadError && (
          <div className="m-4 p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{loadError}</span>
          </div>
        )}

        <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
          {isLoadingLogs ? (
            <div className="p-10 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
              <RefreshCw className="w-5 h-5 animate-spin text-indigo-600" />
              <span>Consultando trilha imutável de auditoria LGPD...</span>
            </div>
          ) : filteredLogs.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              Nenhum registro de auditoria encontrado para os filtros aplicados.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[10px] font-bold uppercase tracking-wider text-slate-600 sticky top-0 z-10">
                <tr>
                  <th className="py-2.5 px-3 whitespace-nowrap">Data / Hora</th>
                  {isSuperAdmin && selectedSchoolFilter === '__ALL__' && (
                    <th className="py-2.5 px-3">Unidade</th>
                  )}
                  <th className="py-2.5 px-3">Usuário & Perfil</th>
                  <th className="py-2.5 px-3">Módulo</th>
                  <th className="py-2.5 px-3">Ação</th>
                  <th className="py-2.5 px-3">Detalhes da Operação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredLogs.map(entry => (
                  <tr key={entry.id} className="hover:bg-slate-50/80 align-top">
                    <td className="py-2.5 px-3 whitespace-nowrap font-mono text-[11px] text-slate-700">
                      {formatDateTimeBr(entry.timestampIso)}
                    </td>
                    {isSuperAdmin && selectedSchoolFilter === '__ALL__' && (
                      <td className="py-2.5 px-3 text-[11px] font-semibold text-slate-700 max-w-[160px] truncate">
                        {schoolNameMap.get(entry.schoolId) || entry.schoolId}
                      </td>
                    )}
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900 break-all">{entry.userEmail}</div>
                      <span className="inline-block mt-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                        {ROLE_LABELS[entry.userRole] || entry.userRole}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="font-mono text-[11px] text-slate-700 bg-slate-100 px-2 py-0.5 rounded">
                        {entry.modulo}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`inline-block text-[10px] font-extrabold px-2 py-0.5 rounded border ${ACTION_TONE(
                          entry.acao
                        )}`}
                      >
                        {entry.acao}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-700 max-w-[420px]">
                      <div className="leading-relaxed break-words">{entry.detalhes}</div>
                      {entry.registroId && entry.registroId !== '-' && (
                        <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                          Ref: {entry.registroId}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
};
