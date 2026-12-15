import React, { useState, useMemo, useRef } from 'react';
import * as XLSX from 'xlsx';
import {
  X,
  FileSpreadsheet,
  UploadCloud,
  CheckCircle2,
  AlertTriangle,
  ArrowRightLeft,
  UserPlus,
  Archive,
  Users,
  Check,
  Sparkles,
  Info,
  ShieldCheck,
  FileUp,
} from 'lucide-react';
import { SchoolClass, Student, UserSession, canEditStudentTutor } from '../types';
import { storageService } from '../data/storageService';
import { getActiveAcademicYear } from '../lib/academicYearState';
import { registrarAuditoria } from '../lib/auditService';

interface SedImportDiffModalProps {
  isOpen: boolean;
  onClose: () => void;
  classes: SchoolClass[];
  students: Student[];
  currentUser?: UserSession | null;
  defaultClassId?: string;
  onCompleted: () => Promise<void> | void;
}

interface ParsedSedRow {
  rowIndex: number;
  name: string;
  ra: string;
  raKey: string;
  rawClass: string;
  resolvedClassId: string;
  resolvedClassName: string;
  guardianName?: string;
  guardianPhone?: string;
  tutor?: string;
  duaNeeds?: string;
  statusRaw?: string;
  isMarkedInactiveInSheet: boolean;
}

function normalizeTextKey(val: string): string {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Normaliza o RA para comparação confiável entre planilhas SED e a base local
 * (remove espaços, pontuação e zeros à esquerda redundantes mantendo o identificador completo).
 */
export function normalizeRaKey(ra?: string): string {
  const cleaned = String(ra || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^0+/, '');
  return cleaned;
}

function matchClassFromText(raw: string, classes: SchoolClass[]): SchoolClass | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;

  // 1. Match exato por ID ou Nome
  const exact = classes.find(
    c =>
      c.id.trim().toLowerCase() === trimmed.toLowerCase() ||
      c.name.trim().toLowerCase() === trimmed.toLowerCase()
  );
  if (exact) return exact;

  // 2. Match normalizado (ex: "9º Ano A" === "9A" / "9 Ano A")
  const normRaw = normalizeTextKey(trimmed)
    .replace(/ano|serie|ensino|fundamental|medio|em|ef|turma/g, '');
  if (!normRaw) return null;

  const byNorm = classes.find(c => {
    const idNorm = normalizeTextKey(c.id).replace(/ano|serie|ensino|fundamental|medio|em|ef|turma/g, '');
    const nameNorm = normalizeTextKey(c.name).replace(/ano|serie|ensino|fundamental|medio|em|ef|turma/g, '');
    return idNorm === normRaw || nameNorm === normRaw;
  });
  if (byNorm) return byNorm;

  // 3. Match parcial contido
  return (
    classes.find(
      c =>
        normalizeTextKey(c.name).includes(normalizeTextKey(trimmed)) ||
        normalizeTextKey(trimmed).includes(normalizeTextKey(c.name))
    ) || null
  );
}

function isInactiveStatusText(status?: string): boolean {
  if (!status) return false;
  const s = status
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return /transfer|baixa|abandon|remanej|nao comp|desist|inativ|conclui/.test(s);
}

function parseMatrixToSedRows(
  matrix: unknown[][],
  classes: SchoolClass[],
  scopeMode: 'single_class' | 'whole_school',
  targetClassId: string
): { rows: ParsedSedRow[]; detectedColumns: string[] } {
  const cleanMatrix = matrix
    .map(row => (Array.isArray(row) ? row.map(cell => String(cell ?? '').trim()) : []))
    .filter(row => row.some(cell => cell.length > 0));

  if (cleanMatrix.length === 0) return { rows: [], detectedColumns: [] };

  // Localiza linha de cabeçalho nas primeiras 15 linhas (planilhas SED costumam ter linhas de título no topo)
  let headerIdx = -1;
  for (let i = 0; i < Math.min(15, cleanMatrix.length); i++) {
    const joined = cleanMatrix[i]
      .map(c =>
        c
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
      )
      .join(' | ');
    const hasName = /(nome|estudante|aluno)/.test(joined);
    const hasRa = /(\bra\b|registro|matricula)/.test(joined);
    if (hasName && (hasRa || cleanMatrix[i].length >= 2)) {
      headerIdx = i;
      break;
    }
  }

  const colMap = {
    name: -1,
    ra: -1,
    raDigit: -1,
    turma: -1,
    guardian: -1,
    phone: -1,
    tutor: -1,
    status: -1,
    dua: -1,
  };
  const detectedColumns: string[] = [];

  if (headerIdx >= 0) {
    const headers = cleanMatrix[headerIdx];
    headers.forEach((rawH, idx) => {
      const h = rawH
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .trim();
      if (!h) return;

      if (colMap.name === -1 && /(nome.*aluno|nome.*estudante|^nome$|estudante|aluno)/.test(h) && !/responsavel|mae|pai|tutor/.test(h)) {
        colMap.name = idx;
        detectedColumns.push(`Nome (${rawH})`);
      } else if (colMap.raDigit === -1 && /(dig|dv).*ra|digito/.test(h)) {
        colMap.raDigit = idx;
        detectedColumns.push(`Dígito RA (${rawH})`);
      } else if (colMap.ra === -1 && (/^ra$|registro.*aluno|num.*ra|\bra\b|matricula/.test(h))) {
        colMap.ra = idx;
        detectedColumns.push(`RA (${rawH})`);
      } else if (colMap.turma === -1 && /(turma|classe|serie.*turma|sala)/.test(h)) {
        colMap.turma = idx;
        detectedColumns.push(`Turma (${rawH})`);
      } else if (colMap.status === -1 && /(situacao|status|movimentacao)/.test(h)) {
        colMap.status = idx;
        detectedColumns.push(`Situação (${rawH})`);
      } else if (colMap.guardian === -1 && /(responsavel|filiacao|mae|pai)/.test(h)) {
        colMap.guardian = idx;
        detectedColumns.push(`Responsável (${rawH})`);
      } else if (colMap.phone === -1 && /(telefone|celular|whatsapp|contato|fone)/.test(h)) {
        colMap.phone = idx;
        detectedColumns.push(`Telefone (${rawH})`);
      } else if (colMap.tutor === -1 && /(tutor)/.test(h)) {
        colMap.tutor = idx;
        detectedColumns.push(`Tutor (${rawH})`);
      } else if (colMap.dua === -1 && /(dua|inclusao|aee|paee|deficiencia|adaptacao|necessidade)/.test(h)) {
        colMap.dua = idx;
        detectedColumns.push(`DUA (${rawH})`);
      }
    });
  }

  const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;
  const fallbackClass = classes.find(c => c.id === targetClassId) || classes[0];
  const rows: ParsedSedRow[] = [];

  for (let i = startRow; i < cleanMatrix.length; i++) {
    const r = cleanMatrix[i];
    if (!r || r.every(c => !c)) continue;

    let name = '';
    let ra = '';
    let rawClass = '';
    let guardianName = '';
    let guardianPhone = '';
    let tutor = '';
    let statusRaw = '';
    let duaNeeds = '';

    if (headerIdx >= 0 && colMap.name >= 0) {
      name = r[colMap.name] || '';
      const raBase = colMap.ra >= 0 ? r[colMap.ra] || '' : '';
      const raDig = colMap.raDigit >= 0 ? r[colMap.raDigit] || '' : '';
      ra = raBase ? (raDig && !raBase.includes('-') ? `${raBase}-${raDig}` : raBase) : '';
      rawClass = colMap.turma >= 0 ? r[colMap.turma] || '' : '';
      guardianName = colMap.guardian >= 0 ? r[colMap.guardian] || '' : '';
      guardianPhone = colMap.phone >= 0 ? r[colMap.phone] || '' : '';
      tutor = colMap.tutor >= 0 ? r[colMap.tutor] || '' : '';
      statusRaw = colMap.status >= 0 ? r[colMap.status] || '' : '';
      duaNeeds = colMap.dua >= 0 ? r[colMap.dua] || '' : '';
    } else {
      // Sem cabeçalho: aceita Nome;RA;Turma;Telefone ou Nome;Turma;RA;Telefone
      name = r[0] || '';
      if (r.length === 2) {
        ra = r[1] || '';
      } else if (r.length === 3) {
        const maybeCls = matchClassFromText(r[1] || '', classes);
        if (maybeCls) {
          rawClass = r[1] || '';
          ra = r[2] || '';
        } else {
          ra = r[1] || '';
          const maybeCls2 = matchClassFromText(r[2] || '', classes);
          if (maybeCls2) rawClass = r[2] || '';
          else guardianPhone = r[2] || '';
        }
      } else if (r.length >= 4) {
        const maybeCls1 = matchClassFromText(r[1] || '', classes);
        const maybeCls2 = matchClassFromText(r[2] || '', classes);
        if (maybeCls1) {
          rawClass = r[1] || '';
          ra = r[2] || '';
          guardianPhone = r[3] || '';
          tutor = r[4] || '';
        } else if (maybeCls2) {
          ra = r[1] || '';
          rawClass = r[2] || '';
          guardianPhone = r[3] || '';
          tutor = r[4] || '';
        } else {
          ra = r[1] || '';
          guardianPhone = r[2] || '';
          tutor = r[3] || '';
        }
      }
    }

    if (!name || /^(nome|estudante|aluno|total)$/i.test(name.trim())) continue;

    const matchedCls =
      scopeMode === 'single_class'
        ? fallbackClass
        : matchClassFromText(rawClass, classes) || fallbackClass;

    const resolvedClassId = matchedCls?.id || targetClassId || '';
    const resolvedClassName = matchedCls?.name || rawClass || targetClassId || 'Turma';

    rows.push({
      rowIndex: i + 1,
      name: name.trim(),
      ra: ra.trim(),
      raKey: normalizeRaKey(ra),
      rawClass,
      resolvedClassId,
      resolvedClassName,
      guardianName: guardianName.trim() || undefined,
      guardianPhone: guardianPhone.trim() || undefined,
      tutor: tutor.trim() || undefined,
      duaNeeds: duaNeeds.trim() || undefined,
      statusRaw: statusRaw.trim() || undefined,
      isMarkedInactiveInSheet: isInactiveStatusText(statusRaw),
    });
  }

  return { rows, detectedColumns };
}

export const SedImportDiffModal: React.FC<SedImportDiffModalProps> = ({
  isOpen,
  onClose,
  classes,
  students,
  currentUser,
  defaultClassId,
  onCompleted,
}) => {
  const canEditTutor = canEditStudentTutor(currentUser?.role);
  const activeYear = getActiveAcademicYear();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [scopeMode, setScopeMode] = useState<'single_class' | 'whole_school'>(
    defaultClassId && defaultClassId !== 'todas' ? 'single_class' : 'whole_school'
  );
  const [targetClassId, setTargetClassId] = useState<string>(
    defaultClassId && defaultClassId !== 'todas'
      ? defaultClassId
      : classes[0]?.id || ''
  );
  const [fileName, setFileName] = useState<string>('');
  const [rawText, setRawText] = useState<string>('');
  const [rawMatrix, setRawMatrix] = useState<unknown[][]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [updateContactsOnExisting, setUpdateContactsOnExisting] = useState<boolean>(false);

  // Seleções granulares do usuário na tela de Resumo das Alterações
  const [excludedNewKeys, setExcludedNewKeys] = useState<Record<string, boolean>>({});
  const [excludedReassignIds, setExcludedReassignIds] = useState<Record<string, boolean>>({});
  const [confirmedTransferIds, setConfirmedTransferIds] = useState<Record<string, boolean>>({});

  const [isApplying, setIsApplying] = useState(false);
  const [resultBanner, setResultBanner] = useState<string | null>(null);

  const parsedResult = useMemo(() => {
    if (rawMatrix.length === 0) return { rows: [], detectedColumns: [] };
    return parseMatrixToSedRows(rawMatrix, classes, scopeMode, targetClassId);
  }, [rawMatrix, classes, scopeMode, targetClassId]);

  // Calcula o Diff comparando os RAs com os estudantes já cadastrados no ano letivo selecionado
  const diff = useMemo(() => {
    const rows = parsedResult.rows;
    const studentsByRa = new Map<string, Student>();
    students.forEach(s => {
      const k = normalizeRaKey(s.ra);
      if (k) studentsByRa.set(k, s);
    });

    const newStudents: ParsedSedRow[] = [];
    const reassignedStudents: { existing: Student; incoming: ParsedSedRow; reactivated: boolean }[] = [];
    const unchangedStudents: { existing: Student; incoming: ParsedSedRow }[] = [];
    const sheetInactiveStudents: { existing: Student; reason: string }[] = [];
    const rowsWithoutRa: ParsedSedRow[] = [];

    const seenRaKeysInSheet = new Set<string>();
    const affectedClassIds = new Set<string>();

    if (scopeMode === 'single_class' && targetClassId) {
      affectedClassIds.add(targetClassId);
    }

    rows.forEach(row => {
      if (row.resolvedClassId) affectedClassIds.add(row.resolvedClassId);

      if (!row.raKey) {
        if (!row.isMarkedInactiveInSheet) {
          rowsWithoutRa.push(row);
          newStudents.push(row);
        }
        return;
      }

      if (seenRaKeysInSheet.has(row.raKey)) return;
      seenRaKeysInSheet.add(row.raKey);

      const existing = studentsByRa.get(row.raKey);

      if (row.isMarkedInactiveInSheet) {
        if (existing && existing.status !== 'transferido') {
          sheetInactiveStudents.push({
            existing,
            reason: `Situação "${row.statusRaw}" na Lista Piloto SED`,
          });
        }
        return;
      }

      if (!existing) {
        newStudents.push(row);
      } else if (existing.status === 'transferido') {
        reassignedStudents.push({ existing, incoming: row, reactivated: true });
      } else if (
        existing.classId !== row.resolvedClassId &&
        normalizeTextKey(existing.className) !== normalizeTextKey(row.resolvedClassName)
      ) {
        reassignedStudents.push({ existing, incoming: row, reactivated: false });
      } else {
        unchangedStudents.push({ existing, incoming: row });
      }
    });

    // Estudantes ativos que estavam nas turmas comparadas e NÃO vieram na nova planilha
    const missingFromSheet: { existing: Student; reason: string }[] = [...sheetInactiveStudents];
    const alreadyListedIds = new Set(missingFromSheet.map(m => m.existing.id));

    if (rows.length > 0 && affectedClassIds.size > 0) {
      students
        .filter(s => s.status !== 'transferido' && affectedClassIds.has(s.classId))
        .forEach(st => {
          if (alreadyListedIds.has(st.id)) return;
          const k = normalizeRaKey(st.ra);
          if (!k || !seenRaKeysInSheet.has(k)) {
            missingFromSheet.push({
              existing: st,
              reason: `Estava em ${st.className}, mas não consta na nova Lista Piloto SED`,
            });
          }
        });
    }

    return {
      newStudents,
      reassignedStudents,
      missingFromSheet,
      unchangedStudents,
      rowsWithoutRa,
      affectedClassCount: affectedClassIds.size,
    };
  }, [parsedResult.rows, students, scopeMode, targetClassId]);

  if (!isOpen) return null;

  const resetSelections = () => {
    setExcludedNewKeys({});
    setExcludedReassignIds({});
    setConfirmedTransferIds({});
    setResultBanner(null);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setParseError(null);
    resetSelections();
    setFileName(file.name);

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        setParseError('A planilha enviada não contém abas válidas.');
        return;
      }
      const sheet = workbook.Sheets[firstSheetName];
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
      setRawMatrix(matrix);
      setRawText('');
    } catch (err) {
      console.error('Erro ao ler planilha SED:', err);
      setParseError('Não foi possível ler o arquivo. Envie um arquivo .xlsx, .xls ou .csv válido.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handlePasteTextChange = (text: string) => {
    setRawText(text);
    setFileName('');
    setParseError(null);
    resetSelections();

    if (!text.trim()) {
      setRawMatrix([]);
      return;
    }

    const lines = text
      .split(/\r?\n/)
      .map(l => l.trim())
      .filter(Boolean);
    const matrix = lines.map(line => {
      if (line.includes('\t')) return line.split('\t');
      if (line.includes(';')) return line.split(';');
      return line.split(',');
    });
    setRawMatrix(matrix);
  };

  const handleLoadSimulationExample = () => {
    resetSelections();
    setParseError(null);
    setFileName('exemplo_lista_piloto_sed.csv');
    const targetCls =
      classes.find(c => c.id === targetClassId) || classes[0];
    const otherCls = classes.find(c => c.id !== targetCls?.id) || targetCls;

    const activeInTarget = students.filter(
      s => s.status !== 'transferido' && (!targetCls || s.classId === targetCls.id)
    );
    const activeInOther = students.filter(
      s => s.status !== 'transferido' && otherCls && s.classId === otherCls.id
    );

    const header = ['Nome do Aluno', 'RA', 'Turma', 'Situação', 'Responsável', 'Telefone'];
    const sampleMatrix: string[][] = [header];

    // Mantém quase todos da turma alvo, removendo 1 para simular Transferido/Inativo
    activeInTarget.slice(0, Math.max(1, activeInTarget.length - 1)).forEach(st => {
      sampleMatrix.push([
        st.name,
        st.ra,
        targetCls?.name || st.className,
        'Ativo',
        st.guardianName || '',
        st.guardianPhone || '',
      ]);
    });

    // Traz 1 aluno de outra turma para simular Remanejamento
    if (activeInOther[0] && targetCls && otherCls && otherCls.id !== targetCls.id) {
      sampleMatrix.push([
        activeInOther[0].name,
        activeInOther[0].ra,
        targetCls.name,
        'Ativo',
        activeInOther[0].guardianName || '',
        activeInOther[0].guardianPhone || '',
      ]);
    }

    // Adiciona 2 novos alunos matriculados
    sampleMatrix.push([
      'Beatriz Helena Moura',
      `00011${activeYear}9901-3`,
      targetCls?.name || '9º A',
      'Ativo',
      'Cláudia Moura',
      '(19) 99812-3344',
    ]);
    sampleMatrix.push([
      'Rafael Augusto Peixoto',
      `00011${activeYear}9902-7`,
      targetCls?.name || '9º A',
      'Ativo',
      'Marcos Peixoto',
      '(19) 99741-8820',
    ]);

    setScopeMode('single_class');
    if (targetCls) setTargetClassId(targetCls.id);
    setRawMatrix(sampleMatrix);
    setRawText('');
  };

  const selectedNew = diff.newStudents.filter(
    r => !excludedNewKeys[r.raKey || `row-${r.rowIndex}`]
  );
  const selectedReassign = diff.reassignedStudents.filter(
    item => !excludedReassignIds[item.existing.id]
  );
  const selectedTransfers = diff.missingFromSheet.filter(
    item => confirmedTransferIds[item.existing.id] === true
  );

  const totalActions =
    selectedNew.length +
    selectedReassign.length +
    selectedTransfers.length +
    (updateContactsOnExisting ? diff.unchangedStudents.length : 0);

  const handleApplyDiff = async () => {
    if (totalActions === 0) return;
    setIsApplying(true);
    setParseError(null);
    try {
      const summary = storageService.applySedPilotDiff({
        toCreate: selectedNew.map(r => ({
          name: r.name,
          ra: r.ra || `${activeYear}-${Math.floor(10000 + Math.random() * 89999)}`,
          classId: r.resolvedClassId,
          className: r.resolvedClassName,
          guardianName: r.guardianName || 'Responsável',
          guardianPhone: r.guardianPhone || '',
          tutor: canEditTutor ? r.tutor || '' : '',
          duaEnabled: Boolean(r.duaNeeds),
          duaNeeds: r.duaNeeds || '',
        })),
        toReassign: selectedReassign.map(item => ({
          studentId: item.existing.id,
          newClassId: item.incoming.resolvedClassId,
          newClassName: item.incoming.resolvedClassName,
          updatedName: item.incoming.name,
          updatedPhone: item.incoming.guardianPhone,
          updatedGuardian: item.incoming.guardianName,
          updatedTutor: canEditTutor ? item.incoming.tutor : undefined,
          reactivateIfTransferred: item.reactivated,
        })),
        toTransfer: selectedTransfers.map(item => ({
          studentId: item.existing.id,
          transferReason: item.reason,
        })),
        toUpdateExisting: updateContactsOnExisting
          ? diff.unchangedStudents.map(item => ({
              studentId: item.existing.id,
              updatedPhone: item.incoming.guardianPhone,
              updatedGuardian: item.incoming.guardianName,
              updatedTutor: canEditTutor ? item.incoming.tutor : undefined,
            }))
          : [],
      });

      void registrarAuditoria(
        'IMPORTOU_LISTA_PILOTO_SED',
        'gestao_turmas',
        `sed_${activeYear}`,
        `Lista Piloto SED (${activeYear}) aplicada: ${summary.createdCount} novo(s), ${summary.reassignedCount} remanejado(s), ${summary.transferredCount} transferido(s), ${summary.updatedCount} contato(s) atualizado(s).`
      );

      await onCompleted();
      setResultBanner(
        `Atualização aplicada no Ano Letivo ${activeYear}: ${summary.createdCount} novo(s) matriculado(s), ${summary.reassignedCount} remanejado(s) com histórico preservado e ${summary.transferredCount} marcado(s) como transferido(s).`
      );
      setRawMatrix([]);
      setRawText('');
      setFileName('');
    } catch (err: any) {
      setParseError(`Erro ao aplicar alterações: ${err?.message || 'falha inesperada'}`);
    } finally {
      setIsApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm">
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden pointer-events-auto animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-600 text-white flex items-center justify-center shadow-xs">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-slate-900 text-base">
                  Importador Inteligente — Lista Piloto SED (Diff por RA)
                </h3>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-800 border border-indigo-200">
                  Ano Letivo {activeYear}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Compara os números de RA da planilha Excel/CSV com a base atual antes de gravar — zero duplicações e histórico 100% preservado.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-5 flex-1 text-xs">
          {resultBanner && (
            <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 flex items-start gap-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">{resultBanner}</p>
                <p className="text-[11px] text-emerald-800">
                  Você pode fechar esta janela ou enviar uma nova planilha para atualizar outra turma.
                </p>
              </div>
            </div>
          )}

          {parseError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{parseError}</span>
            </div>
          )}

          {/* Passo 1: Escopo & Upload */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-800 text-xs uppercase tracking-wide">
                1. Escopo e Planilha da SED / Sala do Futuro
              </span>
              <button
                type="button"
                onClick={handleLoadSimulationExample}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-200 font-semibold text-[11px] cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Simular Diff com Exemplo SED</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-slate-700 block mb-1">Modo de Comparação:</label>
                <div className="grid grid-cols-2 gap-1.5 bg-white p-1 rounded-lg border border-slate-200">
                  <button
                    type="button"
                    onClick={() => {
                      setScopeMode('single_class');
                      resetSelections();
                    }}
                    className={`py-1.5 px-2 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                      scopeMode === 'single_class'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Turma Específica
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setScopeMode('whole_school');
                      resetSelections();
                    }}
                    className={`py-1.5 px-2 rounded-md text-xs font-bold transition-colors cursor-pointer ${
                      scopeMode === 'whole_school'
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Escola / Multi-turma
                  </button>
                </div>
              </div>

              <div>
                <label className="font-bold text-slate-700 block mb-1">
                  {scopeMode === 'single_class'
                    ? 'Turma que está sendo atualizada:'
                    : 'Turma padrão (se alguma linha vier sem turma):'}
                </label>
                <select
                  value={targetClassId}
                  onChange={e => {
                    setTargetClassId(e.target.value);
                    resetSelections();
                  }}
                  className="w-full bg-white border border-slate-300 rounded-lg px-2.5 py-2 text-xs font-semibold text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                >
                  {classes.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.shift})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Upload de arquivo Excel/CSV ou colagem */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="border-2 border-dashed border-indigo-200 hover:border-indigo-400 rounded-xl p-4 bg-white flex flex-col items-center justify-center text-center transition-colors">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv,.txt"
                  onChange={handleFileUpload}
                  className="hidden"
                  id="sed-pilot-file-input"
                />
                <FileUp className="w-7 h-7 text-indigo-600 mb-1.5" />
                <p className="font-bold text-slate-800 text-xs">
                  {fileName ? `Arquivo carregado: ${fileName}` : 'Enviar Planilha Excel (.xlsx / .xls) ou CSV'}
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Reconhece automaticamente colunas da SED: Nome, RA, Dígito RA, Turma, Situação e Telefone.
                </p>
                <label
                  htmlFor="sed-pilot-file-input"
                  className="mt-2.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs cursor-pointer shadow-2xs"
                >
                  Selecionar Arquivo
                </label>
              </div>

              <div className="flex flex-col">
                <label className="font-bold text-slate-700 mb-1">
                  Ou cole os dados da SED/Excel (com ou sem cabeçalho):
                </label>
                <textarea
                  rows={5}
                  value={rawText}
                  onChange={e => handlePasteTextChange(e.target.value)}
                  placeholder={`Nome do Aluno;RA;Turma;Situação;Telefone\nMariana Silva;0001120261234-1;9º A;Ativo;(19) 99999-0000`}
                  className="flex-1 w-full bg-white border border-slate-300 rounded-xl p-2.5 text-[11px] font-mono text-slate-800 focus:ring-2 focus:ring-indigo-500 focus:outline-hidden"
                />
              </div>
            </div>

            {parsedResult.detectedColumns.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600">
                <span className="font-bold text-slate-700">Colunas detectadas:</span>
                {parsedResult.detectedColumns.map((col, idx) => (
                  <span
                    key={idx}
                    className="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-medium"
                  >
                    {col}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* Passo 2: Resumo das Alterações (Diff Preview) */}
          {parsedResult.rows.length > 0 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-black text-slate-900 text-sm flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-indigo-600" />
                  <span>2. Resumo das Alterações (Pré-visualização antes de gravar)</span>
                </h4>
                <span className="text-[11px] text-slate-500 font-semibold">
                  {parsedResult.rows.length} linha(s) lida(s) • {diff.affectedClassCount} turma(s) comparada(s)
                </span>
              </div>

              {/* 4 KPI Cards do Diff */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <div className="flex items-center justify-between text-[11px] font-bold text-emerald-800">
                    <span>Novos Matriculados</span>
                    <UserPlus className="w-3.5 h-3.5" />
                  </div>
                  <div className="text-xl font-black text-emerald-900 mt-0.5 tabular-nums">
                    {diff.newStudents.length}
                  </div>
                  <div className="text-[10px] text-emerald-700">
                    {selectedNew.length} selecionado(s)
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200">
                  <div className="flex items-center justify-between text-[11px] font-bold text-indigo-800">
                    <span>Remanejados de Turma</span>
                    <ArrowRightLeft className="w-3.5 h-3.5" />
                  </div>
                  <div className="text-xl font-black text-indigo-900 mt-0.5 tabular-nums">
                    {diff.reassignedStudents.length}
                  </div>
                  <div className="text-[10px] text-indigo-700">
                    Histórico 100% preservado
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                  <div className="flex items-center justify-between text-[11px] font-bold text-amber-900">
                    <span>Transferidos / Inativos</span>
                    <Archive className="w-3.5 h-3.5" />
                  </div>
                  <div className="text-xl font-black text-amber-950 mt-0.5 tabular-nums">
                    {diff.missingFromSheet.length}
                  </div>
                  <div className="text-[10px] text-amber-800">
                    {selectedTransfers.length} confirmado(s) p/ mover
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="flex items-center justify-between text-[11px] font-bold text-slate-700">
                    <span>Mantidos na Turma</span>
                    <Users className="w-3.5 h-3.5" />
                  </div>
                  <div className="text-xl font-black text-slate-900 mt-0.5 tabular-nums">
                    {diff.unchangedStudents.length}
                  </div>
                  <div className="text-[10px] text-slate-500">Sem mudança de sala</div>
                </div>
              </div>

              {/* Bloco A: Novos Matriculados */}
              {diff.newStudents.length > 0 && (
                <div className="border border-emerald-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-2.5 bg-emerald-50/90 border-b border-emerald-200 flex items-center justify-between">
                    <span className="font-bold text-emerald-950 flex items-center gap-1.5">
                      <UserPlus className="w-4 h-4 text-emerald-700" />
                      <span>Novos Alunos Matriculados ({selectedNew.length}/{diff.newStudents.length})</span>
                    </span>
                    <span className="text-[11px] text-emerald-800">
                      RA não encontrado na base do ano {activeYear}
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100 max-h-44 overflow-y-auto bg-white">
                    {diff.newStudents.map(row => {
                      const key = row.raKey || `row-${row.rowIndex}`;
                      const checked = !excludedNewKeys[key];
                      return (
                        <label
                          key={key}
                          className="px-4 py-2 flex items-center justify-between gap-3 hover:bg-emerald-50/30 cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={e =>
                                setExcludedNewKeys(prev => ({
                                  ...prev,
                                  [key]: !e.target.checked,
                                }))
                              }
                              className="rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                            />
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate">{row.name}</div>
                              <div className="text-[11px] text-slate-500">
                                RA: <strong className="font-mono">{row.ra || 'Auto-gerar'}</strong>
                                {row.guardianPhone ? ` • Tel: ${row.guardianPhone}` : ''}
                              </div>
                            </div>
                          </div>
                          <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[11px] shrink-0">
                            {row.resolvedClassName}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Bloco B: Remanejados de Turma */}
              {diff.reassignedStudents.length > 0 && (
                <div className="border border-indigo-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-2.5 bg-indigo-50/90 border-b border-indigo-200 flex items-center justify-between flex-wrap gap-2">
                    <span className="font-bold text-indigo-950 flex items-center gap-1.5">
                      <ArrowRightLeft className="w-4 h-4 text-indigo-700" />
                      <span>
                        Alunos Remanejados de Turma ({selectedReassign.length}/{diff.reassignedStudents.length})
                      </span>
                    </span>
                    <span className="text-[11px] text-indigo-800 font-semibold">
                      Mesmo RA • Preserva 100% das faltas, ocorrências, alertas e DUA
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100 max-h-44 overflow-y-auto bg-white">
                    {diff.reassignedStudents.map(({ existing, incoming, reactivated }) => {
                      const checked = !excludedReassignIds[existing.id];
                      return (
                        <label
                          key={existing.id}
                          className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-indigo-50/30 cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={e =>
                                setExcludedReassignIds(prev => ({
                                  ...prev,
                                  [existing.id]: !e.target.checked,
                                }))
                              }
                              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                            />
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate flex items-center gap-1.5">
                                <span>{existing.name}</span>
                                {reactivated && (
                                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800 font-bold">
                                    Rematrícula / Reativação
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono">
                                RA: {existing.ra}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 text-[11px] font-bold">
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 line-through">
                              {existing.className}
                            </span>
                            <span className="text-indigo-600">→</span>
                            <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800">
                              {incoming.resolvedClassName}
                            </span>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Bloco C: Transferidos / Inativos (Requer confirmação explícita) */}
              {diff.missingFromSheet.length > 0 && (
                <div className="border border-amber-300 rounded-xl overflow-hidden">
                  <div className="px-4 py-2.5 bg-amber-50 border-b border-amber-200 flex items-center justify-between flex-wrap gap-2">
                    <div>
                      <span className="font-bold text-amber-950 flex items-center gap-1.5">
                        <Archive className="w-4 h-4 text-amber-700" />
                        <span>
                          Possíveis Transferidos / Inativos ({selectedTransfers.length}/
                          {diff.missingFromSheet.length} confirmados)
                        </span>
                      </span>
                      <p className="text-[11px] text-amber-800 mt-0.5">
                        Estavam na turma, mas não vieram na nova planilha. Marque abaixo quem deseja mover para <strong>Transferidos</strong> (todo o histórico permanece preservado).
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const all: Record<string, boolean> = {};
                          diff.missingFromSheet.forEach(m => {
                            all[m.existing.id] = true;
                          });
                          setConfirmedTransferIds(all);
                        }}
                        className="px-2 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] cursor-pointer"
                      >
                        Confirmar Todos
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmedTransferIds({})}
                        className="px-2 py-1 rounded bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 font-semibold text-[11px] cursor-pointer"
                      >
                        Desmarcar
                      </button>
                    </div>
                  </div>
                  <div className="divide-y divide-slate-100 max-h-48 overflow-y-auto bg-white">
                    {diff.missingFromSheet.map(({ existing, reason }) => {
                      const confirmed = confirmedTransferIds[existing.id] === true;
                      return (
                        <label
                          key={existing.id}
                          className={`px-4 py-2.5 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                            confirmed ? 'bg-amber-50/70' : 'hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={confirmed}
                              onChange={e =>
                                setConfirmedTransferIds(prev => ({
                                  ...prev,
                                  [existing.id]: e.target.checked,
                                }))
                              }
                              className="rounded border-amber-400 text-amber-600 focus:ring-amber-500"
                            />
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate">{existing.name}</div>
                              <div className="text-[11px] text-slate-500">
                                RA: <strong className="font-mono">{existing.ra}</strong> • {reason}
                              </div>
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded font-bold text-[10px] shrink-0 ${
                              confirmed
                                ? 'bg-amber-600 text-white'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {confirmed ? 'Marcar Transferido' : 'Manter Ativo'}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Opção de atualizar contatos dos alunos mantidos */}
              {diff.unchangedStudents.length > 0 && (
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3 flex-wrap">
                  <label className="flex items-center gap-2 cursor-pointer text-slate-700 font-medium">
                    <input
                      type="checkbox"
                      checked={updateContactsOnExisting}
                      onChange={e => setUpdateContactsOnExisting(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>
                      {canEditTutor
                        ? `Atualizar telefone, responsável ou tutor dos ${diff.unchangedStudents.length} aluno(s) mantido(s) caso a planilha traga esses campos preenchidos`
                        : `Atualizar telefone ou responsável dos ${diff.unchangedStudents.length} aluno(s) mantido(s) caso a planilha traga esses campos preenchidos`}
                    </span>
                  </label>
                  <span className="text-[11px] text-slate-500 inline-flex items-center gap-1">
                    <Info className="w-3.5 h-3.5" />
                    Campos vazios na planilha nunca apagam dados atuais.
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="text-[11px] text-slate-500">
            {totalActions > 0 ? (
              <span>
                Pronto para aplicar: <strong className="text-emerald-700">{selectedNew.length} novo(s)</strong>,{' '}
                <strong className="text-indigo-700">{selectedReassign.length} remanejado(s)</strong> e{' '}
                <strong className="text-amber-700">{selectedTransfers.length} transferido(s)</strong>.
              </span>
            ) : (
              <span>Envie ou cole a Lista Piloto SED para visualizar a comparação antes de gravar.</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-bold cursor-pointer"
            >
              Fechar
            </button>
            <button
              type="button"
              disabled={isApplying || totalActions === 0}
              onClick={handleApplyDiff}
              className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer shadow-xs disabled:opacity-50"
            >
              {isApplying ? (
                <span>Aplicando alterações...</span>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  <span>Confirmar e Aplicar Alterações ({totalActions})</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
