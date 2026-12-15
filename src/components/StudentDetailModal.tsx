import React, { useState, useEffect, useRef } from 'react';
import { formatDateBr } from '../utils/dateUtils';
import {
  X,
  User,
  Phone,
  MapPin,
  Calendar,
  AlertTriangle,
  Send,
  ShieldAlert,
  Clock,
  CheckCircle2,
  FileText,
  Activity,
  Smartphone,
  Lock,
  Printer,
  Shield,
  ShieldCheck,
  Users,
  ExternalLink,
  MessageSquare,
  Trash2,
  ArrowRightLeft,
  RotateCcw,
  Archive,
  DoorOpen,
  Plus,
  Edit3,
  Sparkles,
  FileCheck2,
  FileSignature,
  Gauge,
  Layers,
  ListFilter,
  Download,
  HeartHandshake,
  Compass
} from 'lucide-react';
import {
  Student,
  AttendanceRecord,
  ParentAlert,
  InterventionCase,
  GateRecord,
  UserSession,
  BimesterSynthesisSheet,
  TutoriaRegistro,
  canViewConfidentialTutoria,
} from '../types';
import { storageService } from '../data/storageService';
import { firestoreService } from '../lib/firestoreService';
import { sinteseFirestoreService } from '../lib/sinteseFirestoreService';
import { tutoriaFirestoreService } from '../lib/tutoriaFirestoreService';
import { getActiveAcademicYear, matchesAcademicYear } from '../lib/academicYearState';
import { getStudentPhones, cleanPhoneForWhatsApp } from '../utils/phoneUtils';
import { isStudentTutorMatch } from '../utils/scheduleUtils';
import { exportTutoriaStudentPdf } from '../utils/tutoriaPdf';
import { carregarOcorrenciasSeguro } from '../lib/sheetsSyncService';
import { ordenarOcorrenciasPorMaisRecentes, parseDataOcorrenciaToTimestamp, obterInfoPreenchimento } from './OcorrenciasManager';
import { calculateCalendarAttendanceRate, getCalendarMetricsSummary } from '../utils/calendarUtils';
import { registrarAuditoria } from '../lib/auditService';
import {
  DUA_ADAPTATION_PRESETS,
  calculatePredictiveStudentRisk,
  getStudentDuaSummary,
} from '../utils/studentRiskUtils';
import {
  generateFrequencyAwarenessTermPdf,
  generateGuardianAttendanceDeclarationPdf,
} from '../utils/studentDossierPdf';
import {
  hasVerifiedConfidentialAccess,
  isConselhoTutelarCase,
  isPrivilegedConfidentialRole,
  needsGoogleElevationForConfidentialData,
} from '../lib/lgpdPolicy';
import { evaluateStudentBimesterRecurrence } from '../utils/ocorrenciasEnhancements';

interface OcorrenciaItem {
  id: string;
  data: string;
  aula: string;
  turma: string;
  estudante: string;
  professor: string;
  ocorrencia: string;
  medida: string;
  auxilio: string;
  descricao: string;
  status: string;
  mediacao?: string;
}

interface TratativaItem {
  id: string;
  data: string;
  estudante: string;
  tratativa: string;
  mediador: string;
}

interface StudentDetailModalProps {
  studentId: string | null;
  onClose: () => void;
  onOpenManualAlert: (student: Student) => void;
  onStudentDeleted?: () => void;
  currentUser?: UserSession | null;
  onVerifyGoogleSession?: () => Promise<boolean>;
  readOnlyMode?: boolean;
}

const VULNERABILITY_PRESETS = [
  'Insegurança alimentar',
  'Conflito ou fragilidade familiar',
  'Questões de saúde emocional',
  'Trabalho infantil / juvenil',
  'Dificuldade de transporte escolar',
  'Acompanhamento CRAS / CREAS',
];

export const StudentDetailModal: React.FC<StudentDetailModalProps> = ({
  studentId,
  onClose,
  onOpenManualAlert,
  onStudentDeleted,
  currentUser,
  onVerifyGoogleSession,
  readOnlyMode = false,
}) => {
  const isProfessor = currentUser?.role === 'professor';
  const isGestaoOrAdmin = isPrivilegedConfidentialRole(currentUser?.role);
  const canEditStudent = isGestaoOrAdmin && !readOnlyMode;
  const canViewConfidentialDetails = hasVerifiedConfidentialAccess(currentUser);
  const canEditVulnerabilities = canViewConfidentialDetails && !readOnlyMode;
  const needsGoogleElevation = needsGoogleElevationForConfidentialData(currentUser);
  const [data, setData] = useState<{
    student: Student;
    attendanceHistory: AttendanceRecord[];
    alerts: ParentAlert[];
    intervention?: InterventionCase;
    ocorrencias?: OcorrenciaItem[];
    tratativas?: TratativaItem[];
    gateRecords?: GateRecord[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deletingStudent, setDeletingStudent] = useState(false);
  const [confirmingTransfer, setConfirmingTransfer] = useState(false);
  const [processingTransfer, setProcessingTransfer] = useState(false);
  const [verifyingGoogle, setVerifyingGoogle] = useState(false);
  const [googleVerifyError, setGoogleVerifyError] = useState<string | null>(null);
  const [isEditingVulnerabilities, setIsEditingVulnerabilities] = useState(false);
  const [vulnerabilityDraft, setVulnerabilityDraft] = useState<string[]>([]);
  const [newVulnerabilityInput, setNewVulnerabilityInput] = useState('');
  const [savingVulnerabilities, setSavingVulnerabilities] = useState(false);

  // Síntese Bimestral para o motor de risco preditivo determinístico
  const [synthesisSheets, setSynthesisSheets] = useState<BimesterSynthesisSheet[]>([]);
  // Registros de Tutoria PEI do estudante (respeitando sigilo e ano letivo)
  const [tutoriaRegistros, setTutoriaRegistros] = useState<TutoriaRegistro[]>([]);

  // Modo de visualização do histórico (Linha do Tempo Unificada vs Seções Detalhadas)
  const [historyViewMode, setHistoryViewMode] = useState<'timeline' | 'sections'>('timeline');
  const [timelineFilter, setTimelineFilter] = useState<
    'todos' | 'frequencia' | 'whatsapp' | 'portaria' | 'ocorrencias' | 'mediacoes' | 'tutoria'
  >('todos');
  const [includePresentInTimeline, setIncludePresentInTimeline] = useState(false);

  // Edição rápida de Inclusão / Adaptação Curricular (DUA)
  const [isEditingDua, setIsEditingDua] = useState(false);
  const [duaEnabledDraft, setDuaEnabledDraft] = useState(false);
  const [duaTagsDraft, setDuaTagsDraft] = useState<string[]>([]);
  const [duaNeedsDraft, setDuaNeedsDraft] = useState('');
  const [savingDua, setSavingDua] = useState(false);

  // Painel rápido de geração de PDFs oficiais (Declaração de Comparecimento & Termo de Ciência)
  const [showDeclarationPanel, setShowDeclarationPanel] = useState(false);
  const [declGuardianName, setDeclGuardianName] = useState('');
  const [declGuardianDoc, setDeclGuardianDoc] = useState('');
  const [declDate, setDeclDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [declArrival, setDeclArrival] = useState('08:00');
  const [declDeparture, setDeclDeparture] = useState(() => {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  });
  const [declReason, setDeclReason] = useState(
    'tratar de assuntos pedagógicos e de acompanhamento da frequência escolar'
  );
  const [pdfFeedback, setPdfFeedback] = useState<string | null>(null);

  const auditedDossierRef = useRef<string | null>(null);
  const auditedSensitiveRef = useRef<string | null>(null);

  const handleTriggerGoogleElevation = async () => {
    if (!onVerifyGoogleSession) return;
    setVerifyingGoogle(true);
    setGoogleVerifyError(null);
    try {
      const ok = await onVerifyGoogleSession();
      if (!ok) {
        setGoogleVerifyError('Confirmação Google não concluída. Tente novamente para liberar dados sigilosos.');
      }
    } finally {
      setVerifyingGoogle(false);
    }
  };

  const handleOpenVulnerabilityEditor = () => {
    if (!data?.student || !canEditVulnerabilities) return;
    setVulnerabilityDraft([...(data.student.vulnerabilityFactors || [])]);
    setNewVulnerabilityInput('');
    setIsEditingVulnerabilities(true);
  };

  const handleAddVulnerabilityTag = (label: string) => {
    const clean = label.trim();
    if (!clean) return;
    if (vulnerabilityDraft.some(v => v.toLowerCase() === clean.toLowerCase())) return;
    setVulnerabilityDraft(prev => [...prev, clean]);
    setNewVulnerabilityInput('');
  };

  const handleSaveVulnerabilities = async () => {
    if (!data?.student || !canEditVulnerabilities) return;
    setSavingVulnerabilities(true);
    try {
      const cleanedList = vulnerabilityDraft.map(v => v.trim()).filter(Boolean);
      const updated = storageService.updateStudent(data.student.id, {
        vulnerabilityFactors: cleanedList,
      });
      if (updated) {
        setData(prev => (prev ? { ...prev, student: updated } : prev));
      } else {
        setData(prev =>
          prev ? { ...prev, student: { ...prev.student, vulnerabilityFactors: cleanedList } } : prev
        );
      }
      void registrarAuditoria(
        'EDITOU_VULNERABILIDADE',
        'dossie_estudante',
        data.student.id,
        `Fatores de vulnerabilidade atualizados para ${data.student.name} (${data.student.className}): ${
          cleanedList.length > 0 ? cleanedList.join(', ') : 'Nenhum fator ativo'
        }.`
      );
      setIsEditingVulnerabilities(false);
      if (onStudentDeleted) onStudentDeleted();
    } catch (e) {
      console.error('Erro ao salvar fatores de vulnerabilidade:', e);
    } finally {
      setSavingVulnerabilities(false);
    }
  };

  // Auditoria automática LGPD ao abrir o Dossiê e ao visualizar campos sigilosos liberados
  useEffect(() => {
    if (!studentId || !data?.student || data.student.id !== studentId) return;

    if (auditedDossierRef.current !== studentId) {
      auditedDossierRef.current = studentId;
      void registrarAuditoria(
        'VISUALIZOU_DOSSIE',
        'dossie_estudante',
        data.student.id,
        `Dossiê do estudante ${data.student.name} (${data.student.className}) aberto no perfil ${currentUser?.role || 'indefinido'}.`
      );
    }

    const sensitiveKey = `${studentId}:${canViewConfidentialDetails ? 'verified' : 'restricted'}`;
    if (canViewConfidentialDetails && auditedSensitiveRef.current !== sensitiveKey) {
      auditedSensitiveRef.current = sensitiveKey;
      if ((data.student.vulnerabilityFactors?.length || 0) > 0) {
        void registrarAuditoria(
          'VISUALIZOU_VULNERABILIDADE',
          'dossie_estudante',
          data.student.id,
          `Visualizou ${data.student.vulnerabilityFactors!.length} fator(es) de vulnerabilidade do estudante ${data.student.name}.`
        );
      }
      const medicalCount = (data.attendanceHistory || []).filter(a => a.status === 'atestado_medico').length;
      if (medicalCount > 0) {
        void registrarAuditoria(
          'VISUALIZOU_ATESTADO_MEDICO',
          'dossie_estudante',
          data.student.id,
          `Visualizou ${medicalCount} registro(s) de atestado médico no dossiê de ${data.student.name}.`
        );
      }
      if (data.intervention && isConselhoTutelarCase(data.intervention)) {
        void registrarAuditoria(
          'VISUALIZOU_CONSELHO_TUTELAR',
          'dossie_estudante',
          data.intervention.id,
          `Visualizou dados de encaminhamento ao Conselho Tutelar no dossiê de ${data.student.name}.`
        );
      }
    }
  }, [studentId, data, canViewConfidentialDetails, currentUser?.role]);

  useEffect(() => {
    if (!studentId) {
      auditedDossierRef.current = null;
      auditedSensitiveRef.current = null;
      setIsEditingVulnerabilities(false);
      setIsEditingDua(false);
      setShowDeclarationPanel(false);
      setPdfFeedback(null);
      setGoogleVerifyError(null);
    }
  }, [studentId]);

  const handleOpenDuaEditor = () => {
    if (!data?.student || !canEditStudent) return;
    const summary = getStudentDuaSummary(data.student);
    setDuaEnabledDraft(summary.active);
    setDuaTagsDraft([...summary.tags]);
    setDuaNeedsDraft(summary.needsText);
    setIsEditingDua(true);
  };

  const handleToggleDuaPreset = (preset: string) => {
    setDuaTagsDraft(prev => {
      const exists = prev.includes(preset);
      const next = exists ? prev.filter(p => p !== preset) : [...prev, preset];
      if (next.length > 0) setDuaEnabledDraft(true);
      return next;
    });
  };

  const handleSaveDua = async () => {
    if (!data?.student || !canEditStudent) return;
    setSavingDua(true);
    try {
      const trimmedNeeds = duaNeedsDraft.trim();
      const active = duaEnabledDraft || duaTagsDraft.length > 0 || trimmedNeeds.length > 0;
      const patch: Partial<Student> = {
        duaEnabled: active,
        duaTags: active ? duaTagsDraft : [],
        duaNeeds: active ? trimmedNeeds : '',
      };
      const updated = storageService.updateStudent(data.student.id, patch);
      setData(prev =>
        prev ? { ...prev, student: updated || { ...prev.student, ...patch } } : prev
      );
      void registrarAuditoria(
        'EDITOU_ESTUDANTE',
        'dossie_estudante',
        data.student.id,
        `Sinalização DUA / Inclusão ${active ? 'atualizada' : 'removida'} para ${data.student.name} (${data.student.className}).`
      );
      setIsEditingDua(false);
      if (onStudentDeleted) onStudentDeleted();
    } catch (e) {
      console.error('Erro ao salvar informações DUA:', e);
    } finally {
      setSavingDua(false);
    }
  };

  const handleOpenDeclarationPanel = () => {
    if (!data?.student) return;
    setDeclGuardianName(data.student.guardianName || '');
    setDeclGuardianDoc('');
    setDeclDate(new Date().toISOString().slice(0, 10));
    const now = new Date();
    const dep = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const arrDate = new Date(now.getTime() - 30 * 60 * 1000);
    const arr = `${String(arrDate.getHours()).padStart(2, '0')}:${String(arrDate.getMinutes()).padStart(2, '0')}`;
    setDeclArrival(arr);
    setDeclDeparture(dep);
    setDeclReason('tratar de assuntos pedagógicos e de acompanhamento da frequência escolar');
    setShowDeclarationPanel(prev => !prev);
  };

  const handleDownloadDeclarationPdf = (e: React.FormEvent) => {
    e.preventDefault();
    if (!data?.student) return;
    const school = storageService.getActiveSchool();
    generateGuardianAttendanceDeclarationPdf({
      school,
      student: data.student,
      currentUser,
      guardianName: declGuardianName.trim() || data.student.guardianName,
      guardianDocument: declGuardianDoc.trim() || undefined,
      meetingDate: declDate,
      arrivalTime: declArrival,
      departureTime: declDeparture,
      reason: declReason.trim(),
    });
    void registrarAuditoria(
      'EXPORTOU_PDF',
      'dossie_estudante',
      data.student.id,
      `Gerou PDF "Declaração de Comparecimento do Responsável" para ${data.student.name} (${data.student.className}).`
    );
    setShowDeclarationPanel(false);
    setPdfFeedback('Declaração de Comparecimento gerada em PDF com sucesso.');
    setTimeout(() => setPdfFeedback(null), 4500);
  };

  const handleDownloadFrequencyTermPdf = () => {
    if (!data?.student || !predictiveRisk) return;
    const school = storageService.getActiveSchool();
    generateFrequencyAwarenessTermPdf({
      school,
      student: data.student,
      currentUser,
      stats: {
        attendanceRate: computedStats.attendanceRate,
        totalAbsences: computedStats.totalAbsences,
        consecutiveAbsences: computedStats.consecutiveAbsences,
        effectiveSchoolDays: computedStats.effectiveSchoolDays,
      },
      riskEvaluation: predictiveRisk,
    });
    void registrarAuditoria(
      'EXPORTOU_PDF',
      'dossie_estudante',
      data.student.id,
      `Gerou PDF "Termo de Ciência de Frequência" para ${data.student.name} (${data.student.className}).`
    );
    setPdfFeedback('Termo de Ciência de Frequência gerado em PDF com sucesso.');
    setTimeout(() => setPdfFeedback(null), 4500);
  };

  const handleTransferCurrentStudent = async () => {
    if (!data?.student || readOnlyMode) return;
    setProcessingTransfer(true);
    try {
      const updated = storageService.transferStudent(data.student.id);
      if (updated) {
        setData(prev => (prev ? { ...prev, student: updated } : prev));
      }
      setConfirmingTransfer(false);
      if (onStudentDeleted) onStudentDeleted();
    } catch (e) {
      console.error('Erro ao transferir estudante:', e);
    } finally {
      setProcessingTransfer(false);
    }
  };

  const handleReactivateCurrentStudent = async () => {
    if (!data?.student || readOnlyMode) return;
    setProcessingTransfer(true);
    try {
      const updated = storageService.reactivateStudent(data.student.id);
      if (updated) {
        setData(prev => (prev ? { ...prev, student: updated } : prev));
      }
      if (onStudentDeleted) onStudentDeleted();
    } catch (e) {
      console.error('Erro ao reativar estudante:', e);
    } finally {
      setProcessingTransfer(false);
    }
  };

  const handleDeleteCurrentStudent = async () => {
    if (!data?.student || readOnlyMode) return;
    setDeletingStudent(true);
    try {
      storageService.deleteStudent(data.student.id);
      await firestoreService.deleteStudent(data.student.id);
      setConfirmingDelete(false);
      if (onStudentDeleted) onStudentDeleted();
      onClose();
    } catch (e) {
      console.error('Erro ao excluir estudante:', e);
    } finally {
      setDeletingStudent(false);
    }
  };

  // Helper para formatar data BR
  const formatarDataBR = (dataStr: string) => formatDateBr(dataStr);

  // Helper para carregar ocorrências e tratativas daquele estudante
  const carregarOcorrenciasETratativas = async (nomeEstudante: string) => {
    let ocorrencias: OcorrenciaItem[] = [];
    let tratativas: TratativaItem[] = [];

    try {
      const res = await carregarOcorrenciasSeguro();
      if (res && res.data) {
        const listaRegs = res.data.registros || [];
        const listaTrat = res.data.tratativasFamilia || [];

        const nomeNorm = (nomeEstudante || '').trim().toLowerCase();
        const filtradasOcorr = listaRegs.filter(
          (r: any) => (r.estudante || '').trim().toLowerCase() === nomeNorm
        );
        ocorrencias = ordenarOcorrenciasPorMaisRecentes(filtradasOcorr) as unknown as OcorrenciaItem[];
        
        const filtradasTrat = listaTrat.filter(
          (t: any) => (t.estudante || '').trim().toLowerCase() === nomeNorm
        );
        tratativas = filtradasTrat.sort(
          (a: any, b: any) => parseDataOcorrenciaToTimestamp(b.data) - parseDataOcorrenciaToTimestamp(a.data)
        );
      }
    } catch (e) {
      console.warn('Erro ao carregar dados para o modal do estudante:', e);
    }

    return { ocorrencias, tratativas };
  };

  useEffect(() => {
    if (!studentId) return;

    let isMounted = true;
    setLoading(true);
    setError(null);

    const loadStudentData = async () => {
      const sId = storageService.getActiveSchoolId();
      const filterGateForStudent = (allGate: GateRecord[], stId: string, stName?: string) => {
        const normName = (stName || '').trim().toLowerCase();
        return (allGate || [])
          .filter(
            g =>
              g.studentId === stId ||
              (normName && (g.studentName || '').trim().toLowerCase() === normName)
          )
          .sort((a, b) => {
            const cmp = (b.date || '').localeCompare(a.date || '');
            return cmp !== 0 ? cmp : (b.time || '').localeCompare(a.time || '');
          });
      };

      const localGateAll = storageService.getGateRecords(undefined, undefined, sId);

      // 1. Fonte de verdade da escola ativa (storageService já sincronizado com Firestore)
      const localData = storageService.getStudentDetails(studentId, sId);
      if (localData && localData.student) {
        const extras = await carregarOcorrenciasETratativas(localData.student.name);
        const studentGate = filterGateForStudent(localGateAll, localData.student.id, localData.student.name);
        if (isMounted) {
          setData({
            ...localData,
            ocorrencias: extras.ocorrencias,
            tratativas: extras.tratativas,
            gateRecords: studentGate,
          });
          setLoading(false);
        }
        return;
      }

      // 2. Fallback: consultar catálogo de estudantes no Firestore caso ainda não esteja em cache
      try {
        const [cloudStudents, cloudAtt, cloudAlerts, cloudInterv, cloudGate] = await Promise.all([
          firestoreService.getStudents(sId),
          firestoreService.getAttendanceRecords(undefined, sId),
          firestoreService.getAlerts(sId),
          firestoreService.getInterventions(sId),
          firestoreService.getGateRecords(undefined, sId),
        ]);
        const foundSt = cloudStudents.find(s => s.id === studentId);
        if (foundSt) {
          const extras = await carregarOcorrenciasETratativas(foundSt.name);
          const studentGate = filterGateForStudent(cloudGate, foundSt.id, foundSt.name);
          if (isMounted) {
            setData({
              student: foundSt,
              attendanceHistory: cloudAtt
                .filter(r => r.studentId === studentId)
                .sort((a, b) => (b.date || '').localeCompare(a.date || '')),
              alerts: cloudAlerts
                .filter(a => a.studentId === studentId)
                .sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || '')),
              intervention: cloudInterv.find(i => i.studentId === studentId),
              ocorrencias: extras.ocorrencias,
              tratativas: extras.tratativas,
              gateRecords: studentGate,
            });
            setLoading(false);
          }
          return;
        }
      } catch (err) {
        console.warn('Erro ao consultar detalhes do estudante no Firestore:', err);
      }

      // Fallback 3: Buscar pelo ID direto no catálogo de estudantes
      const studentObj = storageService.getStudentById(studentId, sId);
      if (studentObj) {
        const history = storageService.getAttendanceRecords(undefined, undefined, sId)
          .filter(r => r.studentId === studentId)
          .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
        const studentAlerts = storageService.getAlerts(sId)
          .filter(a => a.studentId === studentId)
          .sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''));
        const studentIntervention = storageService.getInterventions(sId).find(i => i.studentId === studentId);
        const extras = await carregarOcorrenciasETratativas(studentObj.name);
        const studentGate = filterGateForStudent(localGateAll, studentObj.id, studentObj.name);

        if (isMounted) {
          setData({
            student: studentObj,
            attendanceHistory: history,
            alerts: studentAlerts,
            intervention: studentIntervention,
            ocorrencias: extras.ocorrencias,
            tratativas: extras.tratativas,
            gateRecords: studentGate,
          });
          setLoading(false);
        }
        return;
      }

      // Fallback 4: Reconstrução de Dossiê Histórico (estudante transferido ou removido da lista ativa, mas com registros salvos)
      const history = storageService.getAttendanceRecords(undefined, undefined, sId)
        .filter(r => r.studentId === studentId)
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      const studentAlerts = storageService.getAlerts(sId)
        .filter(a => a.studentId === studentId)
        .sort((a, b) => (b.sentAt || '').localeCompare(a.sentAt || ''));
      const studentIntervention = storageService.getInterventions(sId).find(i => i.studentId === studentId);
      const studentGate = filterGateForStudent(localGateAll, studentId);

      if (history.length > 0 || studentAlerts.length > 0 || studentIntervention || studentGate.length > 0) {
        const inferredName =
          studentIntervention?.studentName ||
          studentAlerts[0]?.studentName ||
          history[0]?.studentName ||
          studentGate[0]?.studentName ||
          'Estudante (Registro Histórico)';
        const inferredClassId =
          studentIntervention?.classId ||
          studentAlerts[0]?.classId ||
          history[0]?.classId ||
          studentGate[0]?.classId ||
          '';
        const inferredClassName =
          studentIntervention?.className ||
          studentAlerts[0]?.className ||
          history[0]?.className ||
          studentGate[0]?.className ||
          'Turma anterior';

        const archivedStudent: Student = {
          id: studentId,
          name: inferredName,
          ra: 'Arquivo / Transferido',
          classId: inferredClassId,
          className: inferredClassName,
          guardianName: studentIntervention?.guardianName || studentAlerts[0]?.guardianName || studentGate[0]?.guardianOrAuthorizedPerson || 'Responsável',
          guardianPhone: studentIntervention?.guardianPhone || studentAlerts[0]?.guardianPhone || studentGate[0]?.guardianPhone || '',
          guardianRelationship: 'Responsável',
          address: '',
          neighborhood: '',
          status: 'transferido',
          riskLevel: 'baixo',
          totalSchoolDays: 45,
          totalAbsences: 0,
          consecutiveAbsences: 0,
          attendanceRate: 100,
          vulnerabilityFactors: [],
          lastAttendanceDate: history[0]?.date || '',
          notes: 'Registro histórico preservado após transferência ou desligamento da matrícula ativa.',
          schoolId: sId,
          previousClassId: inferredClassId,
          previousClassName: inferredClassName,
        };

        const extras = await carregarOcorrenciasETratativas(inferredName);
        if (isMounted) {
          setData({
            student: archivedStudent,
            attendanceHistory: history,
            alerts: studentAlerts,
            intervention: studentIntervention,
            ocorrencias: extras.ocorrencias,
            tratativas: extras.tratativas,
            gateRecords: studentGate,
          });
          setLoading(false);
        }
        return;
      }

      if (isMounted) {
        setError('Estudante não localizado no cadastro escolar.');
        setLoading(false);
      }
    };

    loadStudentData();

    // Carrega planilhas da Síntese Bimestral (respeitando ano letivo ativo e Modo Simulação)
    const activeSchoolId = storageService.getActiveSchoolId();
    const activeYear = getActiveAcademicYear();
    const cachedSheets = sinteseFirestoreService
      .getCachedSheets(activeSchoolId)
      .filter(sh => matchesAcademicYear(sh.anoLetivo, activeYear));
    setSynthesisSheets(cachedSheets);

    sinteseFirestoreService
      .fetchSheets(activeSchoolId, false)
      .then(allSheets => {
        if (!isMounted) return;
        setSynthesisSheets(allSheets.filter(sh => matchesAcademicYear(sh.anoLetivo, activeYear)));
      })
      .catch(() => {});

    const unsubTutoria = tutoriaFirestoreService.subscribeRegistros(
      activeSchoolId,
      allTut => {
        if (!isMounted) return;
        setTutoriaRegistros(
          allTut.filter(
            r =>
              r.studentId === studentId &&
              matchesAcademicYear(r.anoLetivo, activeYear)
          )
        );
      },
      activeYear
    );

    return () => {
      isMounted = false;
      unsubTutoria();
    };
  }, [studentId]);

  // Estatísticas calculadas dinamicamente a partir do histórico real de chamadas
  const computedStats = React.useMemo(() => {
    if (!data) {
      return {
        totalAbsences: 0,
        consecutiveAbsences: 0,
        lastPresenceDate: null,
        attendanceRate: 100,
        effectiveSchoolDays: 1,
      };
    }

    const history = data.attendanceHistory || [];

    // Se ainda não houver histórico de chamadas no diário, utiliza os dados cadastrais
    if (history.length === 0) {
      const calSummary = getCalendarMetricsSummary(storageService.getSchoolCalendar());
      return {
        totalAbsences: data.student.totalAbsences || 0,
        consecutiveAbsences: data.student.consecutiveAbsences || 0,
        lastPresenceDate: data.student.lastAttendanceDate || null,
        attendanceRate: data.student.attendanceRate ?? 100,
        effectiveSchoolDays: calSummary.elapsedSchoolDays || data.student.totalSchoolDays || 1,
      };
    }

    // Ordena do mais recente para o mais antigo cronologicamente
    const sorted = [...history].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

    // Faltas reais registradas no diário eletrônico (contabiliza cada registro de ausência)
    const absenceRecords = sorted.filter(
      r => r.status === 'falta_injustificada' || r.status === 'falta_justificada' || r.status === 'atestado_medico'
    );
    const calculatedTotalAbsences = absenceRecords.length;

    // Faltas consecutivas a partir da chamada mais recente
    let calculatedConsecutive = 0;
    for (const r of sorted) {
      if (r.status === 'falta_injustificada' || r.status === 'falta_justificada' || r.status === 'atestado_medico') {
        calculatedConsecutive++;
      } else if (r.status === 'presente' || (r.status as any) === 'atraso') {
        break;
      }
    }

    // Última data em que o estudante esteve presente ('presente' ou 'atraso')
    const lastPresenceRecord = sorted.find(
      r => r.status === 'presente' || (r.status as any) === 'atraso'
    );
    const lastPresenceDate = lastPresenceRecord ? lastPresenceRecord.date : null;

    const activeCalendar = storageService.getSchoolCalendar();
    const calSummary = getCalendarMetricsSummary(activeCalendar);
    const { attendanceRate: calculatedRate, effectiveSchoolDays } = calculateCalendarAttendanceRate(
      calculatedTotalAbsences,
      activeCalendar,
      data.student.totalSchoolDays
    );

    return {
      totalAbsences: calculatedTotalAbsences,
      consecutiveAbsences: calculatedConsecutive,
      lastPresenceDate,
      attendanceRate: calculatedRate,
      effectiveSchoolDays,
      totalPlannedSchoolDays: calSummary.totalPlannedSchoolDays,
    };
  }, [data]);

  const duaSummary = React.useMemo(
    () => getStudentDuaSummary(data?.student),
    [data?.student]
  );

  // Motor Determinístico Local de Risco Preditivo (4 Indicadores sem custo de IA)
  const predictiveRisk = React.useMemo(() => {
    if (!data?.student) return null;
    return calculatePredictiveStudentRisk({
      student: data.student,
      attendanceRate: computedStats.attendanceRate,
      consecutiveAbsences: computedStats.consecutiveAbsences,
      totalAbsences: computedStats.totalAbsences,
      gateRecords: data.gateRecords || [],
      ocorrencias: data.ocorrencias || [],
      synthesisSheets,
      attendanceHistory: data.attendanceHistory || [],
    });
  }, [data, computedStats, synthesisSheets]);

  const isCurrentUserStudentTutor = React.useMemo(() => {
    if (!data?.student || !currentUser?.name) return false;
    return isStudentTutorMatch(data.student, currentUser.name);
  }, [data?.student, currentUser?.name]);

  const canViewTutoradoOcorrenciaDetails = canViewConfidentialDetails || isCurrentUserStudentTutor;

  const visibleTutoriaRegistros = React.useMemo(
    () => tutoriaRegistros.filter(r => canViewConfidentialTutoria(r, currentUser)),
    [tutoriaRegistros, currentUser]
  );

  const latestProjetoVida = React.useMemo(
    () =>
      visibleTutoriaRegistros.find(r => r.metaProjetoVida && r.metaProjetoVida.trim())
        ?.metaProjetoVida?.trim() || '',
    [visibleTutoriaRegistros]
  );

  type TimelineCategory = 'frequencia' | 'whatsapp' | 'portaria' | 'ocorrencias' | 'mediacoes' | 'tutoria';
  interface UnifiedTimelineEvent {
    id: string;
    category: TimelineCategory;
    timestamp: number;
    dateLabel: string;
    timeLabel?: string;
    badgeLabel: string;
    badgeClass: string;
    dotClass: string;
    title: string;
    detail?: string;
    meta?: string;
    isConfidentialMasked?: boolean;
  }

  const unifiedTimeline = React.useMemo<UnifiedTimelineEvent[]>(() => {
    if (!data) return [];
    const items: UnifiedTimelineEvent[] = [];

    const toTimestamp = (rawDate?: string, rawTime?: string): number => {
      if (!rawDate) return 0;
      const clean = String(rawDate).trim();
      const timePart = rawTime && /^\d{1,2}:\d{2}/.test(rawTime) ? rawTime.slice(0, 5) : '12:00';
      if (/^\d{4}-\d{2}-\d{2}T/.test(clean)) {
        const ms = new Date(clean).getTime();
        return Number.isNaN(ms) ? 0 : ms;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
        const ms = new Date(`${clean}T${timePart}:00`).getTime();
        return Number.isNaN(ms) ? 0 : ms;
      }
      const br = clean.match(/^(\d{2})\/(\d{2})\/(\d{4})/);
      if (br) {
        const ms = new Date(`${br[3]}-${br[2]}-${br[1]}T${timePart}:00`).getTime();
        return Number.isNaN(ms) ? 0 : ms;
      }
      const fallback = parseDataOcorrenciaToTimestamp(clean);
      return Number.isNaN(fallback) ? 0 : fallback;
    };

    // 1. Frequência (faltas, justificadas, atestados, atrasos — presenças opcionais)
    for (const att of data.attendanceHistory || []) {
      if (att.status === 'presente' && !includePresentInTimeline) continue;
      const isAtestado = att.status === 'atestado_medico';
      const isJust = att.status === 'falta_justificada';
      const isAtraso = (att.status as string) === 'atraso';
      const isPres = att.status === 'presente';

      items.push({
        id: `att_${att.id}`,
        category: 'frequencia',
        timestamp: toTimestamp(att.date, '07:30'),
        dateLabel: formatarDataBR(att.date),
        badgeLabel: isAtestado
          ? 'Atestado Médico'
          : isJust
          ? 'Falta Justificada'
          : isAtraso
          ? 'Atraso'
          : isPres
          ? 'Presente'
          : 'Falta Injustificada',
        badgeClass: isAtestado
          ? 'bg-cyan-100 text-cyan-800 border-cyan-200'
          : isJust
          ? 'bg-amber-100 text-amber-800 border-amber-200'
          : isAtraso
          ? 'bg-orange-100 text-orange-800 border-orange-200'
          : isPres
          ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
          : 'bg-rose-100 text-rose-800 border-rose-200',
        dotClass: isAtestado
          ? 'bg-cyan-500'
          : isJust
          ? 'bg-amber-500'
          : isAtraso
          ? 'bg-orange-500'
          : isPres
          ? 'bg-emerald-500'
          : 'bg-rose-500',
        title: isAtestado
          ? 'Registro de Atestado Médico na chamada'
          : isJust
          ? 'Falta justificada registrada'
          : isAtraso
          ? 'Entrada com atraso registrada na chamada'
          : isPres
          ? 'Presença registrada no diário'
          : 'Ausência (falta injustificada) registrada',
        detail: isAtestado
          ? canViewConfidentialDetails
            ? att.medicalCertificate || att.justification || 'Atestado médico homologado'
            : 'Atestado médico ativo (detalhes clínicos restritos — LGPD)'
          : att.justification || undefined,
        meta: att.recordedBy ? `Registrado por: ${att.recordedBy}` : undefined,
        isConfidentialMasked: isAtestado && !canViewConfidentialDetails,
      });
    }

    // 2. Alertas WhatsApp aos Responsáveis
    for (const alt of data.alerts || []) {
      const ts = toTimestamp(alt.sentAt);
      const dt = alt.sentAt ? new Date(alt.sentAt) : null;
      const dateLabel = dt && !Number.isNaN(dt.getTime()) ? dt.toLocaleDateString('pt-BR') : '—';
      const timeLabel =
        dt && !Number.isNaN(dt.getTime())
          ? dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
          : undefined;

      items.push({
        id: `wa_${alt.id}`,
        category: 'whatsapp',
        timestamp: ts,
        dateLabel,
        timeLabel,
        badgeLabel: 'WhatsApp',
        badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
        dotClass: 'bg-emerald-600',
        title: isProfessor
          ? 'Comunicação registrada com a família'
          : alt.triggerLabel || 'Alerta WhatsApp enviado ao responsável',
        detail: isProfessor
          ? 'Conteúdo e retorno dos responsáveis são restritos à Equipe Gestora (LGPD).'
          : alt.guardianFeedback && canViewConfidentialDetails
          ? `${alt.messageContent?.slice(0, 140) || ''}${
              (alt.messageContent?.length || 0) > 140 ? '…' : ''
            } | Retorno: "${alt.guardianFeedback}"`
          : alt.messageContent?.slice(0, 180) || undefined,
        meta: isProfessor
          ? undefined
          : `Status: ${(alt.status || 'enviado').toUpperCase()}${
              alt.guardianName ? ` • Destinatário: ${alt.guardianName}` : ''
            }`,
        isConfidentialMasked: isProfessor,
      });
    }

    // 3. Registros de Portaria (Entradas Tardias & Saídas Antecipadas)
    for (const gr of data.gateRecords || []) {
      const isLate = gr.type === 'entrada_tardia';
      items.push({
        id: `gate_${gr.id}`,
        category: 'portaria',
        timestamp: toTimestamp(gr.date, gr.time),
        dateLabel: formatarDataBR(gr.date),
        timeLabel: gr.time,
        badgeLabel: isLate ? 'Entradas & Saídas • Atraso' : 'Entradas & Saídas • Saída Antecipada',
        badgeClass: isLate
          ? 'bg-amber-100 text-amber-900 border-amber-200'
          : 'bg-purple-100 text-purple-900 border-purple-200',
        dotClass: isLate ? 'bg-amber-500' : 'bg-purple-600',
        title: isLate
          ? `Entrada Tardia${gr.classPeriodName ? ` (${gr.classPeriodName})` : ''}`
          : `Saída Antecipada${gr.classPeriodName ? ` (${gr.classPeriodName})` : ''}`,
        detail: gr.reason || 'Sem motivo detalhado',
        meta: [
          gr.guardianOrAuthorizedPerson ? `Responsável/Acompanhante: ${gr.guardianOrAuthorizedPerson}` : '',
          gr.recordedBy ? `Registrado por: ${gr.recordedBy}` : '',
        ]
          .filter(Boolean)
          .join(' • '),
      });
    }

    // 4. Ocorrências Escolares
    for (const oc of data.ocorrencias || []) {
      items.push({
        id: `occ_${oc.id}`,
        category: 'ocorrencias',
        timestamp: toTimestamp(oc.data, '14:00'),
        dateLabel: formatarDataBR(oc.data),
        badgeLabel: `Ocorrência • ${oc.status || 'Pendente'}`,
        badgeClass:
          oc.status === 'Resolvido' || oc.status === 'Concluído'
            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
            : 'bg-orange-100 text-orange-900 border-orange-200',
        dotClass: 'bg-orange-500',
        title: oc.ocorrencia || 'Ocorrência disciplinar registrada',
        detail: [
          oc.medida ? `Medida: ${oc.medida}` : '',
          oc.descricao ? `"${oc.descricao}"` : '',
          oc.mediacao
            ? canViewTutoradoOcorrenciaDetails
              ? `Parecer da Gestão: ${oc.mediacao}`
              : 'Mediação registrada pela Equipe Gestora (LGPD)'
            : '',
        ]
          .filter(Boolean)
          .join(' — '),
        meta: [oc.aula ? `Aula: ${oc.aula}` : '', oc.professor ? `Docente: ${oc.professor}` : '']
          .filter(Boolean)
          .join(' • '),
      });
    }

    // 5. Mediações Familiares (Tratativas) & Ações da Busca Ativa
    for (const [idx, tr] of (data.tratativas || []).entries()) {
      items.push({
        id: `trat_${tr.id || idx}`,
        category: 'mediacoes',
        timestamp: toTimestamp(tr.data, '15:00'),
        dateLabel: formatarDataBR(tr.data),
        badgeLabel: 'Mediação Familiar',
        badgeClass: 'bg-indigo-100 text-indigo-800 border-indigo-200',
        dotClass: 'bg-indigo-600',
        title: 'Reunião / Tratativa com a Família',
        detail: canViewConfidentialDetails
          ? tr.tratativa
          : 'Ata confidencial de mediação familiar registrada pela Equipe Gestora (LGPD).',
        meta: canViewConfidentialDetails && tr.mediador ? `Mediador(a): ${tr.mediador}` : undefined,
        isConfidentialMasked: !canViewConfidentialDetails,
      });
    }

    if (data.intervention?.actionLog && data.intervention.actionLog.length > 0) {
      for (const [idx, act] of data.intervention.actionLog.entries()) {
        items.push({
          id: `interv_${act.id || idx}`,
          category: 'mediacoes',
          timestamp: toTimestamp(act.date, '16:00'),
          dateLabel: formatarDataBR(act.date),
          badgeLabel: 'Busca Ativa',
          badgeClass: 'bg-sky-100 text-sky-900 border-sky-200',
          dotClass: 'bg-sky-600',
          title: canViewConfidentialDetails
            ? act.action || 'Ação de Busca Ativa'
            : 'Ação de acompanhamento da Busca Ativa',
          detail: canViewConfidentialDetails
            ? [act.notes, act.result ? `Resultado: ${act.result}` : ''].filter(Boolean).join(' • ')
            : 'Detalhes de encaminhamento e mediação da Busca Ativa são restritos à Equipe Gestora (LGPD).',
          meta: canViewConfidentialDetails && act.performedBy ? `Por: ${act.performedBy}` : undefined,
          isConfidentialMasked: !canViewConfidentialDetails,
        });
      }
    }

    // 6. Atendimentos de Tutoria PEI (respeitando sigilo)
    for (const tut of visibleTutoriaRegistros) {
      const dimLabel =
        tut.dimensao === 'academica'
          ? 'Acadêmica'
          : tut.dimensao === 'profissional'
          ? 'Profissional'
          : 'Pessoal';
      items.push({
        id: `tut_${tut.id}`,
        category: 'tutoria',
        timestamp: toTimestamp(tut.data, '13:30'),
        dateLabel: formatarDataBR(tut.data),
        badgeLabel: `Tutoria • ${dimLabel}${tut.sigiloso ? ' (Sigiloso)' : ''}`,
        badgeClass: 'bg-purple-100 text-purple-800 border-purple-200',
        dotClass: 'bg-purple-600',
        title: tut.ocorrenciaId
          ? `Acolhimento / mediação conjunta (${tut.ocorrenciaId})`
          : 'Atendimento individual de Tutoria PEI',
        detail: [
          tut.resumo,
          tut.combinados ? `Combinados: ${tut.combinados}` : '',
          tut.metaProjetoVida ? `Projeto de Vida: ${tut.metaProjetoVida}` : '',
        ]
          .filter(Boolean)
          .join(' — '),
        meta: [
          tut.tutorName ? `Tutor(a): ${tut.tutorName}` : '',
          tut.proximoRetorno ? `Próximo retorno: ${formatarDataBR(tut.proximoRetorno)}` : '',
        ]
          .filter(Boolean)
          .join(' • '),
      });
    }

    return items.sort((a, b) => b.timestamp - a.timestamp);
  }, [
    data,
    includePresentInTimeline,
    canViewConfidentialDetails,
    canViewTutoradoOcorrenciaDetails,
    isProfessor,
    visibleTutoriaRegistros,
  ]);

  const filteredTimeline = React.useMemo(() => {
    if (timelineFilter === 'todos') return unifiedTimeline;
    return unifiedTimeline.filter(item => item.category === timelineFilter);
  }, [unifiedTimeline, timelineFilter]);

  if (!studentId) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[90vh] overflow-hidden flex flex-col shadow-2xl border border-slate-200 animate-in fade-in zoom-in-95 duration-150">
        {/* Modal Header */}
        <div className="px-5 sm:px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-indigo-600 text-white flex items-center justify-center font-bold text-sm shrink-0">
              <User className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-bold text-slate-900 text-base">
                  Dossiê Individual 360º do Estudante
                </h3>
                {readOnlyMode && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-200/80 text-slate-700 text-[10px] font-bold">
                    <Lock className="w-2.5 h-2.5" />
                    <span>Modo Consulta</span>
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                Assiduidade, risco preditivo, linha do tempo unificada e documentos oficiais
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {data?.student && !isProfessor && (
              <>
                <button
                  type="button"
                  onClick={handleOpenDeclarationPanel}
                  className={`font-bold px-2.5 py-1.5 rounded-xl text-[11px] sm:text-xs flex items-center gap-1.5 transition-colors cursor-pointer border ${
                    showDeclarationPanel
                      ? 'bg-emerald-600 text-white border-emerald-700'
                      : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border-emerald-200'
                  }`}
                  title="Emitir Declaração de Comparecimento do Responsável em PDF"
                >
                  <FileCheck2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Declaração de Comparecimento</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadFrequencyTermPdf}
                  className="bg-amber-50 hover:bg-amber-100 text-amber-900 font-bold px-2.5 py-1.5 rounded-xl text-[11px] sm:text-xs flex items-center gap-1.5 transition-colors cursor-pointer border border-amber-200"
                  title="Gerar Termo de Ciência de Frequência em PDF"
                >
                  <FileSignature className="w-3.5 h-3.5 shrink-0" />
                  <span>Termo de Ciência (PDF)</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                if (data?.student) {
                  void registrarAuditoria(
                    'EXPORTOU_PDF',
                    'dossie_estudante',
                    data.student.id,
                    `Impressão/Exportação em PDF do Dossiê Individual de ${data.student.name} (${data.student.className}).`
                  );
                }
                window.print();
              }}
              className="bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold px-2.5 py-1.5 rounded-xl text-[11px] sm:text-xs flex items-center gap-1.5 transition-colors cursor-pointer border border-indigo-200"
              title="Imprimir relatório completo do dossiê"
            >
              <Printer className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">Imprimir Dossiê</span>
            </button>
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-6 overflow-y-auto space-y-6">
          {pdfFeedback && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl px-4 py-2.5 text-xs font-semibold flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                {pdfFeedback}
              </span>
              <button
                type="button"
                onClick={() => setPdfFeedback(null)}
                className="text-emerald-700 hover:text-emerald-950 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {showDeclarationPanel && data?.student && (
            <form
              onSubmit={handleDownloadDeclarationPdf}
              className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 space-y-3 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="font-bold text-emerald-950 text-sm flex items-center gap-1.5">
                  <FileCheck2 className="w-4 h-4 text-emerald-700" />
                  <span>Emitir Declaração de Comparecimento do Responsável (PDF)</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDeclarationPanel(false)}
                  className="text-emerald-700 hover:text-emerald-950 p-1 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-emerald-950 mb-1">
                    Nome do Responsável
                  </label>
                  <input
                    type="text"
                    required
                    value={declGuardianName}
                    onChange={e => setDeclGuardianName(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg text-xs focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-emerald-950 mb-1">
                    RG ou CPF (opcional)
                  </label>
                  <input
                    type="text"
                    placeholder="Ex: 12.345.678-9"
                    value={declGuardianDoc}
                    onChange={e => setDeclGuardianDoc(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg text-xs focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[11px] font-semibold text-emerald-950 mb-1">
                    Data do Atendimento
                  </label>
                  <input
                    type="date"
                    required
                    value={declDate}
                    onChange={e => setDeclDate(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg text-xs focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-emerald-950 mb-1">
                    Horário de Chegada
                  </label>
                  <input
                    type="time"
                    value={declArrival}
                    onChange={e => setDeclArrival(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg text-xs focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-emerald-950 mb-1">
                    Horário de Saída
                  </label>
                  <input
                    type="time"
                    value={declDeparture}
                    onChange={e => setDeclDeparture(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg text-xs focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-emerald-950 mb-1">
                  Finalidade do Comparecimento
                </label>
                <input
                  type="text"
                  value={declReason}
                  onChange={e => setDeclReason(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-white border border-emerald-300 rounded-lg text-xs focus:outline-hidden focus:ring-2 focus:ring-emerald-500"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setShowDeclarationPanel(false)}
                  className="px-3 py-1.5 rounded-lg bg-white border border-emerald-300 text-emerald-900 font-semibold hover:bg-emerald-100 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold flex items-center gap-1.5 cursor-pointer shadow-xs"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Baixar PDF Oficial</span>
                </button>
              </div>
            </form>
          )}

          {loading ? (
            <div className="py-12 text-center text-slate-400">Carregando ficha do estudante...</div>
          ) : error || !data ? (
            <div className="py-12 text-center text-rose-500">Erro: {error || 'Estudante não encontrado'}</div>
          ) : (
            <>
              {/* Transferred Banner if student is transferred */}
              {data.student.status === 'transferido' && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                      <Archive className="w-5 h-5" />
                    </div>
                    <div className="text-xs space-y-1">
                      <div className="font-bold text-amber-950 text-sm flex items-center gap-2">
                        <span>Estudante Transferido — Arquivo Histórico Preservado</span>
                      </div>
                      <div className="text-amber-900 flex flex-wrap gap-x-3 gap-y-1">
                        {data.student.transferredAt && (
                          <span>
                            Data da Transferência: <strong>{formatarDataBR(data.student.transferredAt)}</strong>
                          </span>
                        )}
                        {(data.student.previousClassName || data.student.className) && (
                          <span>
                            Turma de Origem: <strong>{data.student.previousClassName || data.student.className}</strong>
                          </span>
                        )}
                        {data.student.transferDestination && (
                          <span>
                            Destino: <strong>{data.student.transferDestination}</strong>
                          </span>
                        )}
                      </div>
                      {data.student.transferReason && (
                        <p className="text-amber-800 italic">Observação: {data.student.transferReason}</p>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Banner de confirmação da Conta Google cadastrada para desbloqueio de dados sigilosos (LGPD) */}
              {needsGoogleElevation && (
                <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                  <div className="flex items-start gap-2.5">
                    <ShieldCheck className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-bold text-amber-950">
                        Proteção LGPD — Confirme sua Conta Google cadastrada
                      </div>
                      <p className="text-amber-900 leading-relaxed">
                        Acesso exclusivo via Conta Google cadastrada. Para visualizar ou editar fatores de vulnerabilidade, detalhes de atestados, mediação familiar e Conselho Tutelar, confirme sua sessão Google individual.
                      </p>
                      {googleVerifyError && (
                        <p className="text-rose-700 font-semibold">{googleVerifyError}</p>
                      )}
                    </div>
                  </div>
                  {onVerifyGoogleSession && (
                    <button
                      type="button"
                      disabled={verifyingGoogle}
                      onClick={handleTriggerGoogleElevation}
                      className="px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-60 shadow-xs"
                    >
                      <ShieldCheck className="w-4 h-4" />
                      <span>{verifyingGoogle ? 'Confirmando Google...' : 'Confirmar Sessão Google'}</span>
                    </button>
                  )}
                </div>
              )}

              {/* Resumo Geral Seguro (Atestado Ativo + Status Geral de Acompanhamento — visível a todos sem expor sigilo) */}
              {(() => {
                const medicalRecords = (data.attendanceHistory || []).filter(a => a.status === 'atestado_medico');
                const thirtyDaysAgo = new Date();
                thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
                const hasRecentMedical = medicalRecords.some(a => {
                  const d = new Date(a.date);
                  return !Number.isNaN(d.getTime()) && d >= thirtyDaysAgo;
                });
                const hasActiveIntervention = Boolean(data.intervention && data.intervention.stage !== 'encerrado');

                return (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className={`rounded-xl p-3 border flex items-center justify-between gap-2 ${
                      hasRecentMedical
                        ? 'bg-cyan-50/80 border-cyan-200 text-cyan-950'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                    }`}>
                      <div className="flex items-center gap-2">
                        <FileText className={`w-4 h-4 shrink-0 ${hasRecentMedical ? 'text-cyan-700' : 'text-slate-400'}`} />
                        <div>
                          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            Situação de Atestado Médico
                          </div>
                          <div className="font-bold">
                            {hasRecentMedical
                              ? 'Atestado Médico Ativo / Recente'
                              : medicalRecords.length > 0
                              ? 'Sem atestado ativo (histórico anterior)'
                              : 'Sem atestado ativo'}
                          </div>
                        </div>
                      </div>
                      {hasRecentMedical && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-cyan-600 text-white uppercase">
                          Ativo
                        </span>
                      )}
                    </div>

                    <div className={`rounded-xl p-3 border flex items-center justify-between gap-2 ${
                      hasActiveIntervention
                        ? 'bg-indigo-50/80 border-indigo-200 text-indigo-950'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                    }`}>
                      <div className="flex items-center gap-2">
                        <Activity className={`w-4 h-4 shrink-0 ${hasActiveIntervention ? 'text-indigo-700' : 'text-slate-400'}`} />
                        <div>
                          <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            Status Geral de Acompanhamento
                          </div>
                          <div className="font-bold">
                            {hasActiveIntervention
                              ? 'Em acompanhamento pela Equipe Gestora'
                              : 'Acompanhamento pedagógico regular'}
                          </div>
                        </div>
                      </div>
                      {hasActiveIntervention && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-600 text-white uppercase">
                          Ativo
                        </span>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Student Overview Strip */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-lg font-bold text-slate-900">{data.student.name}</span>
                    <span className="text-xs font-semibold px-2 py-0.5 rounded bg-indigo-100 text-indigo-800">
                      {data.student.previousClassName || data.student.className}
                    </span>
                    {duaSummary.active && (
                      <span
                        title={duaSummary.needsText || duaSummary.shortLabel || 'Adaptação Curricular / DUA'}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded bg-violet-50 text-violet-800 border border-violet-200"
                      >
                        <Sparkles className="w-3 h-3 text-violet-600 shrink-0" />
                        <span>DUA / Inclusão</span>
                      </span>
                    )}
                    {(() => {
                      const bimesterRec = evaluateStudentBimesterRecurrence({
                        studentName: data.student.name,
                        registros: data.ocorrencias || [],
                        calendar: storageService.getSchoolCalendar(),
                      });
                      if (!bimesterRec.isRecurrent) return null;
                      return (
                        <span
                          title={`Estudante acumulou ${bimesterRec.countInBimester} ocorrências no ${bimesterRec.bimesterName} — recomenda-se abrir Mediação Familiar.`}
                          className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300"
                        >
                          <AlertTriangle className="w-3 h-3 text-rose-600 shrink-0" />
                          <span>Reincidência no Bimestre ({bimesterRec.countInBimester} registros)</span>
                        </span>
                      );
                    })()}
                    {data.student.status === 'transferido' ? (
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full uppercase bg-amber-100 text-amber-900 border border-amber-300">
                        Transferido
                      </span>
                    ) : predictiveRisk ? (
                      <span
                        className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full uppercase border ${
                          predictiveRisk.riskLevel === 'critico'
                            ? 'bg-rose-100 text-rose-800 border-rose-200'
                            : predictiveRisk.riskLevel === 'alto'
                            ? 'bg-orange-100 text-orange-800 border-orange-200'
                            : predictiveRisk.riskLevel === 'moderado'
                            ? 'bg-amber-100 text-amber-800 border-amber-200'
                            : 'bg-emerald-100 text-emerald-800 border-emerald-200'
                        }`}
                      >
                        {predictiveRisk.label} ({predictiveRisk.score}/100)
                      </span>
                    ) : null}
                  </div>

                  <div className="text-xs text-slate-500 mt-1 flex flex-wrap items-center gap-3">
                    <span>RA: <strong className="text-slate-700">{data.student.ra || 'S/N'}</strong></span>
                    <span>•</span>
                    <span>Status: <strong className="capitalize text-slate-700">{(data.student.status || 'regular').replace(/_/g, ' ')}</strong></span>
                    {data.student.tutor && (
                      <>
                        <span>•</span>
                        <span>Professor(a) Tutor(a): <strong className="text-indigo-700">{data.student.tutor}</strong></span>
                      </>
                    )}
                    {!duaSummary.active && canEditStudent && !isEditingDua && (
                      <>
                        <span>•</span>
                        <button
                          type="button"
                          onClick={handleOpenDuaEditor}
                          className="text-violet-700 hover:text-violet-900 font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3" />
                          <span>+ Sinalizar DUA / Inclusão</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {!isProfessor && data.student.status !== 'transferido' && (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        onClose();
                        onOpenManualAlert(data.student);
                      }}
                      className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer shadow-xs"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Disparar Alerta Agora</span>
                    </button>
                  </div>
                )}
              </div>

              {/* Cartão Discreto de Inclusão / Adaptação Curricular (DUA) */}
              {(duaSummary.active || isEditingDua) && (
                <div className="rounded-xl border border-violet-200 bg-violet-50/50 p-4 text-xs space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 font-bold text-violet-950">
                      <Sparkles className="w-4 h-4 text-violet-600 shrink-0" />
                      <span>Inclusão / Adaptação Curricular (DUA)</span>
                      <span className="text-[10px] font-medium px-2 py-0.5 rounded bg-white text-violet-700 border border-violet-200">
                        Orientação pedagógica (sem laudo médico)
                      </span>
                    </div>
                    {canEditStudent && !isEditingDua && (
                      <button
                        type="button"
                        onClick={handleOpenDuaEditor}
                        className="text-[11px] font-bold text-violet-800 hover:text-violet-950 bg-white hover:bg-violet-100 px-2.5 py-1 rounded-lg border border-violet-200 flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Editar DUA</span>
                      </button>
                    )}
                  </div>

                  {isEditingDua ? (
                    <div className="bg-white rounded-lg border border-violet-200 p-3 space-y-3">
                      <label className="flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={duaEnabledDraft}
                          onChange={e => setDuaEnabledDraft(e.target.checked)}
                          className="w-4 h-4 rounded accent-violet-600"
                        />
                        <span>Manter sinalização discreta "DUA / Inclusão" ativa para docentes e gestão</span>
                      </label>

                      <div>
                        <span className="text-[11px] font-semibold text-slate-600 block mb-1.5">
                          Estratégias e apoios pedagógicos:
                        </span>
                        <div className="flex flex-wrap gap-1.5">
                          {DUA_ADAPTATION_PRESETS.map(preset => {
                            const selected = duaTagsDraft.includes(preset);
                            return (
                              <button
                                key={preset}
                                type="button"
                                onClick={() => handleToggleDuaPreset(preset)}
                                className={`text-[11px] px-2.5 py-1 rounded-full font-medium border transition-colors cursor-pointer ${
                                  selected
                                    ? 'bg-violet-600 text-white border-violet-700'
                                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-violet-300'
                                }`}
                              >
                                {selected ? '✓ ' : '+ '}
                                {preset}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <label className="text-[11px] font-semibold text-slate-600 block mb-1">
                          Necessidades Específicas / Adaptação Curricular (DUA)
                        </label>
                        <textarea
                          rows={2}
                          value={duaNeedsDraft}
                          onChange={e => {
                            setDuaNeedsDraft(e.target.value);
                            if (e.target.value.trim()) setDuaEnabledDraft(true);
                          }}
                          placeholder="Ex: Avaliações com enunciados objetivos, tempo estendido, apoio visual e acompanhamento de PAEE..."
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-violet-500"
                        />
                      </div>

                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setIsEditingDua(false)}
                          className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          disabled={savingDua}
                          onClick={handleSaveDua}
                          className="px-3.5 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-700 text-white font-bold cursor-pointer disabled:opacity-50"
                        >
                          {savingDua ? 'Salvando...' : 'Salvar Adaptação DUA'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {duaSummary.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {duaSummary.tags.map(tag => (
                            <span
                              key={tag}
                              className="px-2 py-0.5 rounded-md bg-white border border-violet-200 text-violet-900 font-semibold text-[11px]"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                      {duaSummary.needsText ? (
                        <p className="text-violet-950 leading-relaxed bg-white/80 rounded-lg p-2.5 border border-violet-100">
                          {duaSummary.needsText}
                        </p>
                      ) : duaSummary.tags.length === 0 ? (
                        <p className="text-violet-800/80 italic">
                          Estudante sinalizado para adaptação curricular (DUA). Utilize o botão "Editar DUA" para detalhar estratégias pedagógicas.
                        </p>
                      ) : null}
                    </div>
                  )}
                </div>
              )}

              {/* Attendance Statistics Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="bg-white border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Taxa de Presença</div>
                  <div className={`text-xl font-extrabold mt-0.5 ${computedStats.attendanceRate < 75 ? 'text-rose-600' : 'text-slate-900'}`}>
                    {computedStats.attendanceRate}%
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">Mínimo legal: 75%</div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Faltas Acumuladas</div>
                  <div className="text-xl font-extrabold text-slate-900 mt-0.5">{computedStats.totalAbsences}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5">Em {computedStats.effectiveSchoolDays} dias letivos</div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Faltas Consecutivas</div>
                  <div className="text-xl font-extrabold text-rose-600 mt-0.5">{computedStats.consecutiveAbsences}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5">Gatilho ativo aos 3 dias</div>
                </div>

                <div className="bg-white border border-slate-200 rounded-lg p-3">
                  <div className="text-slate-500">Última Presença</div>
                  <div className="text-sm font-bold text-slate-800 mt-1">
                    {computedStats.lastPresenceDate ? formatarDataBR(computedStats.lastPresenceDate) : 'Sem presença recente'}
                  </div>
                </div>
              </div>

              {/* Risco Preditivo Determinístico (4 Indicadores Locais — sem custo de IA) */}
              {predictiveRisk && (
                <div className="border border-slate-200 rounded-xl p-4 bg-white space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Gauge className="w-4 h-4 text-indigo-600 shrink-0" />
                      <div>
                        <h4 className="font-bold text-slate-900 text-sm">
                          Risco Preditivo 360º (Cálculo Local em 4 Indicadores)
                        </h4>
                        <p className="text-[11px] text-slate-500">{predictiveRisk.summary}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`text-xs font-extrabold px-2.5 py-1 rounded-lg border ${
                          predictiveRisk.riskLevel === 'critico'
                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                            : predictiveRisk.riskLevel === 'alto'
                            ? 'bg-orange-50 text-orange-800 border-orange-200'
                            : predictiveRisk.riskLevel === 'moderado'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        }`}
                      >
                        {predictiveRisk.label} • {predictiveRisk.score}/100 pts
                      </span>
                    </div>
                  </div>

                  {/* Barra geral de risco */}
                  <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${
                        predictiveRisk.riskLevel === 'critico'
                          ? 'bg-rose-600'
                          : predictiveRisk.riskLevel === 'alto'
                          ? 'bg-orange-500'
                          : predictiveRisk.riskLevel === 'moderado'
                          ? 'bg-amber-500'
                          : 'bg-emerald-500'
                      }`}
                      style={{ width: `${Math.max(4, Math.min(100, predictiveRisk.score))}%` }}
                    />
                  </div>

                  {/* 4 Indicadores Detalhados */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {predictiveRisk.indicators.map(ind => {
                      const pct = ind.maxPoints > 0 ? Math.round((ind.points / ind.maxPoints) * 100) : 0;
                      const barColor =
                        ind.severity === 'critico'
                          ? 'bg-rose-500'
                          : ind.severity === 'alerta'
                          ? 'bg-orange-500'
                          : ind.severity === 'atencao'
                          ? 'bg-amber-500'
                          : 'bg-emerald-500';
                      const pillColor =
                        ind.severity === 'critico'
                          ? 'bg-rose-50 text-rose-800 border-rose-200'
                          : ind.severity === 'alerta'
                          ? 'bg-orange-50 text-orange-800 border-orange-200'
                          : ind.severity === 'atencao'
                          ? 'bg-amber-50 text-amber-800 border-amber-200'
                          : 'bg-emerald-50 text-emerald-800 border-emerald-200';
                      return (
                        <div
                          key={ind.id}
                          className="p-2.5 rounded-lg border border-slate-200/90 bg-slate-50/70 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-slate-800 text-[11px]">{ind.label}</span>
                            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${pillColor}`}>
                              {ind.points}/{ind.maxPoints} pts
                            </span>
                          </div>
                          <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                            <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="text-slate-600 truncate" title={ind.detail}>
                              {ind.detail}
                            </span>
                            <span className="font-semibold text-slate-800 shrink-0">{ind.valueLabel}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Disciplinas abaixo da média na Síntese Bimestral */}
                  {predictiveRisk.belowAverageDisciplines.length > 0 && (
                    <div className="pt-1 flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-bold text-rose-800">Abaixo da média (Síntese):</span>
                      {predictiveRisk.belowAverageDisciplines.map((d, idx) => (
                        <span
                          key={`${d.bimestre}_${d.disciplina}_${idx}`}
                          className="text-[10px] font-semibold px-2 py-0.5 rounded bg-rose-50 text-rose-800 border border-rose-200"
                        >
                          {d.disciplina}: {d.nota.toFixed(1).replace('.', ',')} ({d.bimestre})
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Family & Contact Info */}
              <div className="border border-slate-200 rounded-xl p-4 bg-slate-50/50 space-y-2 text-xs">
                <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5 mb-2">
                  <Phone className="w-4 h-4 text-indigo-600" />
                  <span>Contatos e Localização da Família</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-slate-700">
                  <div>
                    <span className="text-slate-400 block">Responsável Principal:</span>
                    <strong className="text-slate-900">{data.student.guardianName}</strong> ({data.student.guardianRelationship})
                  </div>
                  <div>
                    <span className="text-slate-400 block mb-0.5">Telefone(s) / WhatsApp:</span>
                    {isProfessor ? (
                      <div className="flex items-center gap-2 p-2.5 bg-slate-100 rounded-lg border border-slate-200 text-slate-600 font-medium text-xs">
                        <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        <span>Telefone restrito à equipe gestora e coordenação (LGPD)</span>
                      </div>
                    ) : (() => {
                      const phones = getStudentPhones(data.student.guardianPhone);
                      if (phones.length === 0) {
                        return <strong className="text-slate-900">{data.student.guardianPhone || 'Não informado'}</strong>;
                      }

                      return (
                        <div className="space-y-1.5">
                          {phones.length > 1 && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-800 bg-emerald-100 px-1.5 py-0.2 rounded-full">
                              <Smartphone className="w-2.5 h-2.5" /> {phones.length} telefones cadastrados
                            </span>
                          )}
                          <div className="flex flex-col gap-1">
                            {phones.map((p, idx) => (
                              <div key={idx} className="flex items-center gap-2">
                                <span className="font-mono text-sm font-bold text-slate-900">
                                  {p.formatted}
                                </span>
                                <a
                                  href={p.whatsAppUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 bg-emerald-50 hover:bg-emerald-100 px-2 py-0.5 rounded border border-emerald-200 transition-colors"
                                  title={`Abrir WhatsApp com ${p.formatted}`}
                                >
                                  <Phone className="w-3 h-3 text-emerald-600" />
                                  <span>WhatsApp</span>
                                </a>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                  <div>
                    <span className="text-slate-400 block">Endereço Residencial:</span>
                    {isProfessor ? (
                      <span className="inline-flex items-center gap-1.5 text-slate-500 font-medium">
                        <Lock className="w-3 h-3" /> Restrito à equipe gestora (LGPD)
                      </span>
                    ) : (
                      <strong className="text-slate-900">{data.student.address}</strong>
                    )}
                  </div>
                  <div>
                    <span className="text-slate-400 block">Bairro:</span>
                    <strong className="text-slate-900">{data.student.neighborhood}</strong>
                  </div>
                </div>

                {/* Fatores de Vulnerabilidade (Visibilidade Granular LGPD + Edição Auditada) */}
                <div className="mt-3 pt-3 border-t border-slate-200">
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <span className="text-slate-600 font-semibold flex items-center gap-1.5">
                      <Shield className="w-3.5 h-3.5 text-rose-600" />
                      <span>Fatores de Risco / Vulnerabilidade (Dado Sigiloso LGPD)</span>
                    </span>
                    {canEditVulnerabilities && !isEditingVulnerabilities && (
                      <button
                        type="button"
                        onClick={handleOpenVulnerabilityEditor}
                        className="text-[11px] font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 px-2 py-0.5 rounded border border-indigo-200 flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Editar Vulnerabilidades</span>
                      </button>
                    )}
                  </div>

                  {canViewConfidentialDetails ? (
                    isEditingVulnerabilities ? (
                      <div className="space-y-2.5 bg-white p-3 rounded-lg border border-indigo-200">
                        <div className="flex flex-wrap gap-1.5">
                          {vulnerabilityDraft.length === 0 ? (
                            <span className="text-[11px] text-slate-400 italic">Nenhum fator adicionado.</span>
                          ) : (
                            vulnerabilityDraft.map((vf, i) => (
                              <span
                                key={i}
                                className="inline-flex items-center gap-1 bg-rose-50 border border-rose-200 text-rose-800 px-2 py-0.5 rounded text-[11px] font-medium"
                              >
                                <span>{vf}</span>
                                <button
                                  type="button"
                                  onClick={() => setVulnerabilityDraft(prev => prev.filter((_, idx) => idx !== i))}
                                  className="text-rose-500 hover:text-rose-800 cursor-pointer"
                                  aria-label={`Remover ${vf}`}
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </span>
                            ))
                          )}
                        </div>

                        <div className="flex gap-1.5">
                          <input
                            type="text"
                            value={newVulnerabilityInput}
                            onChange={e => setNewVulnerabilityInput(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleAddVulnerabilityTag(newVulnerabilityInput);
                              }
                            }}
                            placeholder="Adicionar fator de vulnerabilidade..."
                            className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-hidden focus:ring-2 focus:ring-indigo-500"
                          />
                          <button
                            type="button"
                            onClick={() => handleAddVulnerabilityTag(newVulnerabilityInput)}
                            className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-lg border border-slate-300 flex items-center gap-1 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>Incluir</span>
                          </button>
                        </div>

                        <div className="flex flex-wrap gap-1">
                          {VULNERABILITY_PRESETS.map(preset => (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => handleAddVulnerabilityTag(preset)}
                              className="text-[10px] px-2 py-0.5 rounded-full bg-slate-100 hover:bg-indigo-50 text-slate-600 hover:text-indigo-700 border border-slate-200 cursor-pointer"
                            >
                              + {preset}
                            </button>
                          ))}
                        </div>

                        <div className="flex justify-end gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => setIsEditingVulnerabilities(false)}
                            className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg cursor-pointer"
                          >
                            Cancelar
                          </button>
                          <button
                            type="button"
                            disabled={savingVulnerabilities}
                            onClick={handleSaveVulnerabilities}
                            className="px-3 py-1 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-lg cursor-pointer disabled:opacity-50"
                          >
                            {savingVulnerabilities ? 'Salvando...' : 'Salvar (Auditado)'}
                          </button>
                        </div>
                      </div>
                    ) : data.student.vulnerabilityFactors && data.student.vulnerabilityFactors.length > 0 ? (
                      <div className="flex flex-wrap gap-1.5">
                        {data.student.vulnerabilityFactors.map((vf, i) => (
                          <span key={i} className="bg-rose-50 border border-rose-200 text-rose-800 px-2 py-0.5 rounded text-[11px] font-medium">
                            {vf}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[11px] text-slate-400 italic">Nenhum fator de vulnerabilidade registrado.</p>
                    )
                  ) : needsGoogleElevation ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 bg-amber-50/80 border border-amber-200 rounded-lg text-amber-900 text-[11px]">
                      <span className="flex items-center gap-1.5 font-medium">
                        <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                        <span>Confirme sua sessão Google individual para visualizar ou editar vulnerabilidades.</span>
                      </span>
                      {onVerifyGoogleSession && (
                        <button
                          type="button"
                          disabled={verifyingGoogle}
                          onClick={handleTriggerGoogleElevation}
                          className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold cursor-pointer disabled:opacity-60"
                        >
                          Confirmar Google
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 p-2.5 bg-slate-100 rounded-lg border border-slate-200 text-slate-600 font-medium text-[11px]">
                      <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                      <span>Fatores de vulnerabilidade são sigilosos e visíveis apenas à Equipe Gestora (LGPD).</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Seletor de Visualização do Histórico (Linha do Tempo Unificada 360º vs Seções Detalhadas) */}
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
                  <div className="inline-flex rounded-xl bg-slate-100 p-1 border border-slate-200">
                    <button
                      type="button"
                      onClick={() => setHistoryViewMode('timeline')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${
                        historyViewMode === 'timeline'
                          ? 'bg-white text-indigo-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>Linha do Tempo Unificada ({unifiedTimeline.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setHistoryViewMode('sections')}
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer ${
                        historyViewMode === 'sections'
                          ? 'bg-white text-indigo-700 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Layers className="w-3.5 h-3.5" />
                      <span>Visão por Seções Detalhadas</span>
                    </button>
                  </div>

                  {historyViewMode === 'timeline' && (
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includePresentInTimeline}
                        onChange={e => setIncludePresentInTimeline(e.target.checked)}
                        className="w-3.5 h-3.5 rounded accent-indigo-600"
                      />
                      <span>Mostrar presenças normais</span>
                    </label>
                  )}
                </div>

                {historyViewMode === 'timeline' && (
                  <div className="space-y-3">
                    {/* Filtros por categoria */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ListFilter className="w-3.5 h-3.5 text-slate-400 mr-0.5" />
                      {(
                        [
                          { id: 'todos', label: `Todos (${unifiedTimeline.length})` },
                          {
                            id: 'frequencia',
                            label: `Frequência (${unifiedTimeline.filter(i => i.category === 'frequencia').length})`,
                          },
                          {
                            id: 'whatsapp',
                            label: `WhatsApp (${unifiedTimeline.filter(i => i.category === 'whatsapp').length})`,
                          },
                          {
                            id: 'portaria',
                            label: `Entradas & Saídas (${unifiedTimeline.filter(i => i.category === 'portaria').length})`,
                          },
                          {
                            id: 'ocorrencias',
                            label: `Ocorrências (${unifiedTimeline.filter(i => i.category === 'ocorrencias').length})`,
                          },
                          {
                            id: 'mediacoes',
                            label: `Mediações (${unifiedTimeline.filter(i => i.category === 'mediacoes').length})`,
                          },
                          {
                            id: 'tutoria',
                            label: `Tutoria (${unifiedTimeline.filter(i => i.category === 'tutoria').length})`,
                          },
                        ] as const
                      ).map(tab => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setTimelineFilter(tab.id)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors cursor-pointer ${
                            timelineFilter === tab.id
                              ? 'bg-indigo-600 text-white border-indigo-700'
                              : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    {filteredTimeline.length === 0 ? (
                      <div className="p-6 text-center bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-500">
                        Nenhum evento encontrado nesta categoria da linha do tempo.
                      </div>
                    ) : (
                      <div className="relative pl-5 space-y-3 before:content-[''] before:absolute before:left-[7px] before:top-2 before:bottom-2 before:w-0.5 before:bg-slate-200 max-h-[420px] overflow-y-auto pr-1">
                        {filteredTimeline.map(ev => (
                          <div
                            key={ev.id}
                            className="relative bg-slate-50/90 hover:bg-white border border-slate-200 rounded-xl p-3 text-xs transition-colors"
                          >
                            <span
                              className={`absolute -left-[18px] top-3.5 w-3 h-3 rounded-full ring-4 ring-white ${ev.dotClass}`}
                            />
                            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase border ${ev.badgeClass}`}
                                >
                                  {ev.badgeLabel}
                                </span>
                                <span className="font-bold text-slate-900">{ev.title}</span>
                              </div>
                              <span className="text-[11px] font-semibold text-slate-500 whitespace-nowrap">
                                {ev.dateLabel}
                                {ev.timeLabel ? ` • ${ev.timeLabel}` : ''}
                              </span>
                            </div>
                            {ev.detail && (
                              <p
                                className={`text-[11px] leading-relaxed ${
                                  ev.isConfidentialMasked
                                    ? 'text-slate-500 italic flex items-center gap-1.5'
                                    : 'text-slate-700'
                                }`}
                              >
                                {ev.isConfidentialMasked && <Lock className="w-3 h-3 shrink-0 text-slate-400" />}
                                <span>{ev.detail}</span>
                              </p>
                            )}
                            {ev.meta && (
                              <div className="text-[10px] text-slate-500 mt-1 font-medium">{ev.meta}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {historyViewMode === 'sections' && (
                <div className="space-y-6">
              {/* Bloco Tutoria PEI (Projeto de Vida + Atendimentos visíveis) */}
              {(visibleTutoriaRegistros.length > 0 || data.student.tutor) && (
                <div className="border border-purple-200 rounded-xl p-4 bg-purple-50/30 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-purple-950 text-sm flex items-center gap-1.5">
                      <HeartHandshake className="w-4 h-4 text-purple-600" />
                      <span>Tutoria PEI ({visibleTutoriaRegistros.length})</span>
                    </div>
                    {(isGestaoOrAdmin || isCurrentUserStudentTutor) && (
                      <button
                        type="button"
                        onClick={() => {
                          exportTutoriaStudentPdf({
                            school: storageService.getActiveSchool(),
                            student: data.student,
                            records: visibleTutoriaRegistros,
                            currentUser,
                            anoLetivo: getActiveAcademicYear(),
                            attendanceRate: computedStats.attendanceRate,
                            ocorrenciasCount: data.ocorrencias?.length || 0,
                          });
                          void registrarAuditoria(
                            'EXPORTOU_PDF',
                            'tutoria',
                            data.student.id,
                            `Exportou Ficha de Tutoria PEI a partir do Dossiê de ${data.student.name}.`
                          );
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white hover:bg-purple-50 text-purple-800 border border-purple-200 font-bold text-[11px] cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>Ficha Tutoria (PDF)</span>
                      </button>
                    )}
                  </div>

                  {latestProjetoVida && (
                    <div className="bg-white border border-purple-100 rounded-lg p-2.5 flex items-start gap-2">
                      <Compass className="w-3.5 h-3.5 text-purple-600 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold text-purple-900">Projeto de Vida: </span>
                        <span className="text-slate-700">{latestProjetoVida}</span>
                      </div>
                    </div>
                  )}

                  {visibleTutoriaRegistros.length === 0 ? (
                    <p className="text-slate-500 italic">Nenhum atendimento de tutoria registrado neste ano.</p>
                  ) : (
                    <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                      {visibleTutoriaRegistros.slice(0, 6).map(tut => (
                        <div key={tut.id} className="bg-white border border-purple-100 rounded-lg p-2.5 space-y-1">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <span className="font-bold text-slate-900">
                              {formatarDataBR(tut.data)} • {tut.dimensao === 'academica' ? 'Acadêmica' : tut.dimensao === 'profissional' ? 'Profissional' : 'Pessoal'}
                              {tut.sigiloso ? ' • Sigiloso' : ''}
                            </span>
                            <span className="text-[10px] text-slate-500">{tut.tutorName}</span>
                          </div>
                          <p className="text-slate-700">{tut.resumo}</p>
                          {tut.combinados && (
                            <p className="text-[11px] text-slate-600">
                              <strong>Combinados:</strong> {tut.combinados}
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Active Intervention Case Box if present (Visibilidade Granular LGPD) */}
              {data.intervention && (
                canViewConfidentialDetails ? (
                  <div className="border border-indigo-200 rounded-xl p-4 bg-indigo-50/40 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="font-bold text-indigo-950 text-sm flex items-center gap-1.5">
                        <ShieldAlert className="w-4 h-4 text-indigo-600" />
                        <span>Caso de Busca Ativa em Andamento</span>
                      </div>
                      <span className="bg-indigo-600 text-white font-bold text-[10px] px-2 py-0.5 rounded uppercase tracking-wider">
                        Fase: {(data.intervention.stage || '').replace(/_/g, ' ')}
                      </span>
                    </div>

                    <p className="text-slate-700"><strong>Motivo:</strong> {data.intervention.reason}</p>
                    <p className="text-slate-700"><strong>Orientador(a) responsável:</strong> {data.intervention.assignedPedagogue}</p>

                    <div className="mt-2 text-slate-800">
                      <span className="font-bold block mb-1">Última Ação Realizada:</span>
                      {data.intervention.actionLog && data.intervention.actionLog[0] && (
                        <div className="bg-white p-2.5 rounded border border-indigo-100">
                          <div className="font-semibold text-slate-900">{data.intervention.actionLog[0].action}</div>
                          <div className="text-slate-600 text-[11px]">{data.intervention.actionLog[0].notes}</div>
                          <div className="text-emerald-700 font-semibold text-[11px] mt-0.5">
                            Resultado: {data.intervention.actionLog[0].result}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : needsGoogleElevation ? (
                  <div className="border border-amber-200 rounded-xl p-4 bg-amber-50/60 space-y-2 text-xs">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="font-bold text-amber-950 text-sm flex items-center gap-1.5">
                        <Lock className="w-4 h-4 text-amber-700" />
                        <span>Acompanhamento de Busca Ativa / Conselho Tutelar (Requer Confirmação Google)</span>
                      </div>
                      {onVerifyGoogleSession && (
                        <button
                          type="button"
                          disabled={verifyingGoogle}
                          onClick={handleTriggerGoogleElevation}
                          className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] cursor-pointer disabled:opacity-60"
                        >
                          Confirmar Google para Ver Detalhes
                        </button>
                      )}
                    </div>
                    <p className="text-amber-900">
                      Este estudante possui caso ativo de Busca Ativa. Confirme sua sessão Google individual para acessar detalhes confidenciais e encaminhamentos legais.
                    </p>
                  </div>
                ) : (
                  <div className="border border-indigo-200 rounded-xl p-4 bg-indigo-50/30 text-xs flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <ShieldAlert className="w-4 h-4 text-indigo-600 shrink-0" />
                      <div>
                        <div className="font-bold text-indigo-950">Status de Acompanhamento: Em andamento pela Equipe Gestora</div>
                        <p className="text-slate-600 text-[11px] mt-0.5">
                          Detalhes confidenciais de mediação familiar e eventuais encaminhamentos ao Conselho Tutelar são restritos à Equipe Gestora (LGPD).
                        </p>
                      </div>
                    </div>
                    <Lock className="w-4 h-4 text-slate-400 shrink-0" />
                  </div>
                )
              )}

              {/* History of Alerts sent to Guardians */}
              <div>
                <div className="font-bold text-slate-900 text-sm mb-2 flex items-center gap-1.5">
                  <Send className="w-4 h-4 text-amber-600" />
                  <span>Histórico de Alertas aos Responsáveis ({(data.alerts || []).length})</span>
                </div>

                {isProfessor ? (
                  <div className="flex items-center gap-2 text-xs text-slate-600 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                    <Lock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span>
                      {(data.alerts || []).length > 0
                        ? `${data.alerts.length} comunicação(ões) registrada(s) com a família. Conteúdo e retorno dos responsáveis são restritos à Equipe Gestora (LGPD).`
                        : 'Nenhum alerta registrado até o momento.'}
                    </span>
                  </div>
                ) : !data.alerts || data.alerts.length === 0 ? (
                  <div className="text-xs text-slate-400 p-3 bg-slate-50 rounded-lg">
                    Nenhum alerta foi emitido para este aluno até o momento.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {data.alerts.map(alt => (
                      <div key={alt.id} className="p-3 bg-slate-50 rounded-lg border border-slate-200 text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-slate-900">{alt.triggerLabel}</span>
                          <span className="text-[11px] text-slate-400 font-medium">
                            {alt.sentAt ? new Date(alt.sentAt).toLocaleString('pt-BR') : '—'} • {(alt.status || 'enviado').toUpperCase()}
                          </span>
                        </div>
                        <p className="text-slate-600 text-[11px] line-clamp-2">{alt.messageContent}</p>
                        {alt.guardianFeedback && canViewConfidentialDetails && (
                          <div className="text-emerald-800 bg-emerald-50 p-1.5 rounded text-[11px]">
                            <strong>Retorno do Responsável:</strong> "{alt.guardianFeedback}"
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Recent Attendance Records */}
              <div>
                <div className="font-bold text-slate-900 text-sm mb-2 flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Calendar className="w-4 h-4 text-slate-600" />
                    <span>Histórico de Frequência Escolar</span>
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500">
                    Taxa: <strong>{computedStats.attendanceRate.toFixed(1)}%</strong>
                  </span>
                </div>

                <div className="border border-slate-200 rounded-lg overflow-x-auto text-xs">
                  <table className="w-full text-left">
                    <thead className="bg-slate-100 text-slate-600 font-semibold">
                      <tr>
                        <th className="p-2.5">Data</th>
                        <th className="p-2.5">Status</th>
                        <th className="p-2.5">Registrado Por</th>
                        <th className="p-2.5">Justificativa / Observação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(data.attendanceHistory || []).slice(0, 8).map(att => (
                        <tr key={att.id}>
                          <td className="p-2.5 font-medium text-slate-800">{att.date}</td>
                          <td className="p-2.5">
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
                              {att.status === 'atestado_medico' ? 'Atestado Médico' : (att.status || '').replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td className="p-2.5 text-slate-500">{att.recordedBy}</td>
                          <td className="p-2.5 text-slate-600">
                            {att.status === 'atestado_medico' ? (
                              <span className="font-medium text-cyan-900 bg-cyan-50 px-2 py-0.5 rounded border border-cyan-200 text-[11px] inline-block">
                                {canViewConfidentialDetails
                                  ? (att.medicalCertificate || att.justification || 'Atestado médico homologado')
                                  : 'Atestado médico ativo (detalhes restritos — LGPD)'}
                              </span>
                            ) : att.status === 'falta_justificada' ? (
                              <span className="font-medium text-amber-900 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 text-[11px] inline-block">
                                {att.justification || 'Falta justificada homologada'}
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
              </div>

              {/* Ocorrências Disciplinares Registradas */}
              <div>
                <div className="font-bold text-slate-900 text-sm mb-2 flex items-center justify-between flex-wrap gap-2">
                  <span className="flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 text-amber-600" />
                    <span>Registro de Ocorrências Escolares ({data.ocorrencias?.length || 0})</span>
                  </span>
                  {(() => {
                    const bimesterRec = evaluateStudentBimesterRecurrence({
                      studentName: data.student.name,
                      registros: data.ocorrencias || [],
                      calendar: storageService.getSchoolCalendar(),
                    });
                    if (!bimesterRec.isRecurrent) return null;
                    return (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300">
                        <AlertTriangle className="w-3 h-3 text-rose-600 shrink-0" />
                        <span>
                          Reincidência no {bimesterRec.bimesterName} ({bimesterRec.countInBimester} registros) — sugerir Mediação Familiar
                        </span>
                      </span>
                    );
                  })()}
                </div>

                {!data.ocorrencias || data.ocorrencias.length === 0 ? (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-500 italic">
                    Nenhuma ocorrência disciplinar registrada para este estudante.
                  </div>
                ) : (
                  <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                    {data.ocorrencias.map(oc => {
                      const phones = getStudentPhones(data.student.guardianPhone);
                      const primaryPhone = phones.length > 0 ? phones[0] : null;
                      const msgTexto = `Prezado(a) responsável pelo(a) estudante ${data.student.name} (${data.student.className}), informamos o registro de ocorrência escolar em ${formatarDataBR(oc.data)} (${oc.aula}): "${oc.ocorrencia}". Medida aplicada: "${oc.medida}". Docente: ${oc.professor}. Estamos à disposição na escola para alinhamento pedagógico.`;
                      const waUrl = primaryPhone ? `https://wa.me/${cleanPhoneForWhatsApp(primaryPhone.digits)}?text=${encodeURIComponent(msgTexto)}` : '#';

                      return (
                        <div key={oc.id} className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs space-y-1.5">
                          <div className="flex justify-between items-center">
                            <span className="font-bold text-slate-800">
                              📅 {formatarDataBR(oc.data)} ({oc.aula}) — Prof: {oc.professor}
                            </span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              (oc.status === 'Resolvido' || oc.status === 'Concluído' || String(oc.status || '').toLowerCase() === 'concluido')
                                ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                : (oc.status === 'Em Andamento' || String(oc.status || '').toLowerCase() === 'em andamento')
                                ? 'bg-blue-100 text-blue-800 border border-blue-200'
                                : 'bg-amber-100 text-amber-800 border border-amber-200'
                            }`}>
                              {oc.status === 'Resolvido' || oc.status === 'Concluído'
                                ? '✅ Concluído'
                                : oc.status === 'Em Andamento'
                                ? '⏳ Em Andamento'
                                : '🚨 ' + (oc.status || 'Pendente')}
                            </span>
                          </div>
                          <p className="text-slate-900 font-semibold">{oc.ocorrencia}</p>
                          <p className="text-slate-600 text-[11px]">
                            <strong>Medida:</strong> {oc.medida}
                          </p>
                          {oc.descricao && (
                            <p className="text-[11px] text-slate-600 italic bg-white p-2 rounded-lg border border-slate-200">
                              "{oc.descricao}"
                            </p>
                          )}
                          {oc.mediacao && (
                            canViewTutoradoOcorrenciaDetails ? (
                              <div className="p-2 bg-indigo-50 border border-indigo-100 rounded-lg text-[11px] text-indigo-950">
                                <strong>📋 Parecer / Ação da Gestão:</strong> {oc.mediacao}
                              </div>
                            ) : (
                              <div className="p-2 bg-slate-100 border border-slate-200 rounded-lg text-[11px] text-slate-600 flex items-center gap-1.5">
                                <Lock className="w-3 h-3 text-slate-500 shrink-0" />
                                <span>Mediação registrada pela Equipe Gestora (detalhes confidenciais restritos — LGPD).</span>
                              </div>
                            )
                          )}

                          {/* Auditoria de Preenchimento (Exclusivo Gestão/Admin) */}
                          {isGestaoOrAdmin && (() => {
                            const info = obterInfoPreenchimento(oc as any);
                            return (
                              <div className="p-2 bg-slate-100/90 rounded-lg border border-slate-200 text-[11px] space-y-1">
                                <div className="flex items-center justify-between gap-1.5 flex-wrap">
                                  <span className="text-slate-700 font-medium">
                                    🕒 <strong>Preenchido pelo Docente:</strong> {info.dataHoraFormatada}
                                  </span>
                                  <span className={`font-bold px-1.5 py-0.5 rounded text-[10px] ${
                                    info.tempoDecorridoOuTipo === 'no_ato'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : info.tempoDecorridoOuTipo === 'posterior'
                                      ? (info.diasDiferenca && info.diasDiferenca > 1)
                                        ? 'bg-rose-100 text-rose-800'
                                        : 'bg-amber-100 text-amber-800'
                                      : 'bg-slate-200 text-slate-800'
                                  }`}>
                                    {info.tagBadge}
                                  </span>
                                </div>
                                {info.detalheAuditoria && (
                                  <p className="text-[10px] text-slate-500 font-mono">
                                    {info.detalheAuditoria}
                                  </p>
                                )}
                              </div>
                            );
                          })()}

                          {/* Envio via WhatsApp (Apenas Gestão/Admin) */}
                          {isGestaoOrAdmin && primaryPhone && (
                            <div className="pt-1.5 border-t border-slate-200 flex justify-end">
                              <a
                                href={waUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-2.5 py-1 rounded-lg text-[11px] flex items-center gap-1 transition-colors cursor-pointer"
                                title="Enviar notificação ao responsável via WhatsApp"
                              >
                                <Phone className="w-3 h-3" />
                                <span>Enviar aos Pais (WhatsApp)</span>
                              </a>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Histórico de Portaria (Entradas Tardias & Saídas Antecipadas) */}
              <div>
                <div className="font-bold text-slate-900 text-sm mb-2 flex items-center justify-between flex-wrap gap-2">
                  <span className="flex items-center gap-1.5">
                    <DoorOpen className="w-4 h-4 text-sky-600" />
                    <span>Histórico de Entradas &amp; Saídas ({data.gateRecords?.length || 0})</span>
                  </span>
                  {data.gateRecords && data.gateRecords.length > 0 && (
                    <div className="flex items-center gap-1.5 text-[10px] font-bold">
                      <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200">
                        {data.gateRecords.filter(g => g.type === 'entrada_tardia').length} Atraso(s)
                      </span>
                      <span className="px-2 py-0.5 rounded-md bg-purple-50 text-purple-800 border border-purple-200">
                        {data.gateRecords.filter(g => g.type === 'saida_antecipada').length} Saída(s) Antecipada(s)
                      </span>
                    </div>
                  )}
                </div>

                {!data.gateRecords || data.gateRecords.length === 0 ? (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-500 italic">
                    Nenhuma entrada em atraso ou saída antecipada registrada para este estudante.
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-lg overflow-x-auto text-xs max-h-56 overflow-y-auto">
                    <table className="w-full text-left">
                      <thead className="bg-slate-100 text-slate-600 font-semibold sticky top-0">
                        <tr>
                          <th className="p-2.5">Data / Hora</th>
                          <th className="p-2.5">Tipo</th>
                          <th className="p-2.5">Aula / Motivo</th>
                          <th className="p-2.5">Responsável / Autorização</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.gateRecords.slice(0, 15).map(gr => (
                          <tr key={gr.id}>
                            <td className="p-2.5 font-medium text-slate-800 whitespace-nowrap">
                              {formatarDataBR(gr.date)} • {gr.time}
                            </td>
                            <td className="p-2.5 whitespace-nowrap">
                              <span
                                className={`px-2 py-0.5 rounded font-bold text-[10px] uppercase ${
                                  gr.type === 'entrada_tardia'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-purple-100 text-purple-800'
                                }`}
                              >
                                {gr.type === 'entrada_tardia' ? 'Entrada Tardia' : 'Saída Antecipada'}
                              </span>
                            </td>
                            <td className="p-2.5 text-slate-700">
                              {gr.classPeriodName && (
                                <span className="font-semibold text-blue-800 block text-[11px]">
                                  {gr.classPeriodName}
                                </span>
                              )}
                              <span>{gr.reason || '—'}</span>
                            </td>
                            <td className="p-2.5 text-slate-600">
                              {gr.guardianOrAuthorizedPerson || gr.recordedBy || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Tratativas Realizadas em Reunião com a Família (Sigilo LGPD) */}
              <div>
                <div className="font-bold text-slate-900 text-sm mb-2 flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-indigo-600" />
                  <span>
                    Tratativas Realizadas em Reunião com a Família
                    {canViewConfidentialDetails ? ` (${data.tratativas?.length || 0})` : ''}
                  </span>
                </div>

                {canViewConfidentialDetails ? (
                  !data.tratativas || data.tratativas.length === 0 ? (
                    <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-500 italic">
                      Nenhuma ata ou tratativa de reunião com responsáveis registrada até o momento.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {data.tratativas.map((tr, idx) => (
                        <div key={tr.id || idx} className="p-3 bg-indigo-50/50 border border-indigo-100 border-l-4 border-l-indigo-600 rounded-r-xl text-xs">
                          <div className="flex justify-between items-center text-indigo-900 font-bold mb-1">
                            <span>📅 {tr.data}</span>
                            <span className="text-[11px] font-semibold text-slate-500">
                              Mediador(a): {tr.mediador || 'Gestão'}
                            </span>
                          </div>
                          <p className="text-slate-800 whitespace-pre-line leading-relaxed">{tr.tratativa}</p>
                        </div>
                      ))}
                    </div>
                  )
                ) : needsGoogleElevation ? (
                  <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-medium">
                      <Lock className="w-4 h-4 text-amber-700 shrink-0" />
                      <span>Atas de mediação familiar exigem confirmação da sua Conta Google cadastrada para visualização (LGPD).</span>
                    </span>
                    {onVerifyGoogleSession && (
                      <button
                        type="button"
                        disabled={verifyingGoogle}
                        onClick={handleTriggerGoogleElevation}
                        className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] cursor-pointer disabled:opacity-60"
                      >
                        Confirmar Google
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="p-3 bg-slate-100 border border-slate-200 rounded-xl text-xs text-slate-600 flex items-center gap-2">
                    <Lock className="w-4 h-4 text-slate-500 shrink-0" />
                    <span>Detalhes confidenciais de mediação familiar são visíveis apenas para Direção, Coordenação/PAAC e Administração Escolar (LGPD).</span>
                  </div>
                )}
              </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Modal Footer */}
        <div className="px-6 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {canEditStudent && data?.student && data.student.ra !== 'Arquivo / Transferido' && data.student.status !== 'transferido' && !confirmingDelete && !confirmingTransfer && (
              <button
                type="button"
                onClick={() => setConfirmingTransfer(true)}
                className="px-3 py-2 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 text-xs font-bold rounded-lg cursor-pointer transition-colors flex items-center gap-1.5"
                title="Mover estudante para a sessão de transferidos preservando o histórico"
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                <span>Transferir Estudante</span>
              </button>
            )}

            {canEditStudent && data?.student && data.student.ra !== 'Arquivo / Transferido' && data.student.status === 'transferido' && !confirmingDelete && (
              <button
                type="button"
                disabled={processingTransfer}
                onClick={handleReactivateCurrentStudent}
                className="px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 text-xs font-bold rounded-lg cursor-pointer transition-colors flex items-center gap-1.5 disabled:opacity-50"
                title="Reativar matrícula na turma de origem"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{processingTransfer ? 'Reativando...' : 'Reativar Matrícula'}</span>
              </button>
            )}

            {canEditStudent && data?.student && confirmingTransfer && (
              <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 px-3 py-1.5 rounded-lg">
                <span className="text-xs font-bold text-amber-900">
                  Mover {data.student.name} para Transferidos?
                </span>
                <button
                  type="button"
                  disabled={processingTransfer}
                  onClick={handleTransferCurrentStudent}
                  className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold rounded cursor-pointer disabled:opacity-50"
                >
                  {processingTransfer ? 'Movendo...' : 'Sim, Transferir'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingTransfer(false)}
                  className="px-2 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold rounded cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            )}

            {canEditStudent && data?.student && data.student.ra !== 'Arquivo / Transferido' && !confirmingDelete && !confirmingTransfer && (
              <button
                type="button"
                onClick={() => setConfirmingDelete(true)}
                className="px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold rounded-lg cursor-pointer transition-colors flex items-center gap-1.5"
                title="Remover estudante da lista ativa (preservando o histórico escolar)"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Excluir Estudante</span>
              </button>
            )}
            {canEditStudent && data?.student && confirmingDelete && (
              <div className="flex items-center gap-2 bg-rose-50 border border-rose-200 px-3 py-1.5 rounded-lg">
                <span className="text-xs font-bold text-rose-800">
                  Confirmar exclusão de {data.student.name}?
                </span>
                <button
                  type="button"
                  disabled={deletingStudent}
                  onClick={handleDeleteCurrentStudent}
                  className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded cursor-pointer disabled:opacity-50"
                >
                  {deletingStudent ? 'Excluindo...' : 'Sim, Excluir'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingDelete(false)}
                  className="px-2 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-semibold rounded cursor-pointer"
                >
                  Cancelar
                </button>
              </div>
            )}
          </div>

          <button
            onClick={() => {
              setConfirmingDelete(false);
              setConfirmingTransfer(false);
              onClose();
            }}
            className="px-4 py-2 bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold rounded-lg cursor-pointer transition-colors"
          >
            Fechar Dossiê
          </button>
        </div>
      </div>
    </div>
  );
};
