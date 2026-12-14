import { jsPDF } from 'jspdf';
import type {
  InterventionCase,
  ParentAlert,
  School,
  SchoolCalendarConfig,
  Student,
  UserSession,
} from '../types';
import { getCalendarDayStatus, normalizeCalendarDate } from './calendarUtils';
import { formatDateBr } from './dateUtils';

function sanitizeFileSlug(text: string): string {
  return String(text || 'estudante')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 48);
}

export function formatDateBrShort(raw?: string): string {
  return formatDateBr(raw, true);
}

/**
 * Conta quantos dias úteis/letivos se passaram desde `sinceDateRaw` até hoje.
 * Usa o calendário escolar oficial (feriados/recessos) quando a data está dentro do ano do calendário,
 * e faz fallback seguro para dias úteis (segunda a sexta) caso contrário.
 */
export function countSchoolDaysSince(
  sinceDateRaw?: string,
  calendar?: SchoolCalendarConfig | null,
  referenceDateRaw?: string
): number {
  const startIso = normalizeCalendarDate(sinceDateRaw);
  if (!startIso || !/^\d{4}-\d{2}-\d{2}$/.test(startIso)) return 0;

  const refDate = referenceDateRaw
    ? new Date(normalizeCalendarDate(referenceDateRaw) + 'T12:00:00')
    : new Date();
  refDate.setHours(12, 0, 0, 0);

  const startDate = new Date(startIso + 'T12:00:00');
  if (Number.isNaN(startDate.getTime()) || startDate >= refDate) return 0;

  // Limite de segurança de 365 dias corridos
  const maxDays = 365;
  let schoolDays = 0;
  const cursor = new Date(startDate);
  cursor.setDate(cursor.getDate() + 1);

  let guard = 0;
  while (cursor <= refDate && guard < maxDays) {
    guard++;
    const yyyy = cursor.getFullYear();
    const mm = String(cursor.getMonth() + 1).padStart(2, '0');
    const dd = String(cursor.getDate()).padStart(2, '0');
    const iso = `${yyyy}-${mm}-${dd}`;
    const dow = cursor.getDay();

    if (calendar && calendar.year === yyyy) {
      const status = getCalendarDayStatus(iso, calendar);
      if (status.isSchoolDay) {
        schoolDays++;
      } else if (!status.bimester && dow !== 0 && dow !== 6 && !status.event) {
        // Caso esteja fora da janela dos bimestres cadastrados (ex: início/fim de período), conta dia útil
        schoolDays++;
      }
    } else if (dow !== 0 && dow !== 6) {
      schoolDays++;
    }

    cursor.setDate(cursor.getDate() + 1);
  }

  return schoolDays;
}

/**
 * Avalia o SLA de permanência no estágio atual do caso de Busca Ativa.
 * Regra prática: > 5 dias letivos em "Contato Telefônico/WhatsApp" sem retorno da família
 * gera alerta visual sugerindo escalonamento para "Convocação / Reunião Presencial".
 */
export function evaluateInterventionSla(params: {
  caseItem: InterventionCase;
  alerts?: ParentAlert[];
  calendar?: SchoolCalendarConfig | null;
}): {
  daysInStage: number;
  stageSinceDate: string;
  hasFamilyResponse: boolean;
  isContactOverdue: boolean;
  isCriticalOverdue: boolean;
  slaMessage?: string;
} {
  const { caseItem, alerts = [], calendar } = params;
  const stageSinceDate = normalizeCalendarDate(
    caseItem.stageUpdatedAt || caseItem.lastUpdatedAt || caseItem.openedAt
  );
  const daysInStage = countSchoolDaysSince(stageSinceDate, calendar);

  // Verifica se houve resposta da família após entrada na etapa de contato
  const studentAlerts = alerts.filter(a => a.studentId === caseItem.studentId);
  const hasAlertResponse = studentAlerts.some(a => {
    const responded = a.status === 'respondido' || Boolean(a.guardianFeedback?.trim());
    if (!responded) return false;
    const alertIso = normalizeCalendarDate(a.sentAt);
    return !stageSinceDate || !alertIso || alertIso >= stageSinceDate;
  });

  const hasLogConfirmation = (caseItem.actionLog || []).some(log => {
    const logIso = normalizeCalendarDate(log.date);
    if (stageSinceDate && logIso && logIso < stageSinceDate) return false;
    const text = `${log.result || ''} ${log.notes || ''}`.toLowerCase();
    return (
      text.includes('confirmou') ||
      text.includes('compareceu') ||
      text.includes('respondeu') ||
      text.includes('retornou') ||
      text.includes('justificou')
    );
  });

  const hasFamilyResponse = hasAlertResponse || hasLogConfirmation;
  const isContactStage = caseItem.stage === 'contato_telefonico_whatsapp';
  const isContactOverdue = isContactStage && daysInStage > 5 && !hasFamilyResponse;
  const isCriticalOverdue = isContactStage && daysInStage >= 8 && !hasFamilyResponse;

  let slaMessage: string | undefined;
  if (isContactOverdue) {
    slaMessage = `Parado há ${daysInStage} dias letivos em Contato sem retorno da família — recomenda-se escalonar para Convocação Presencial.`;
  }

  return {
    daysInStage,
    stageSinceDate,
    hasFamilyResponse,
    isContactOverdue,
    isCriticalOverdue,
    slaMessage,
  };
}

function drawSchoolHeader(
  doc: jsPDF,
  school: School | undefined | null,
  title: string,
  subtitle: string
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 18;

  doc.setFillColor(30, 41, 59);
  doc.rect(0, 0, pageWidth, 25, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.text((school?.name || 'UNIDADE ESCOLAR').toUpperCase(), pageWidth / 2, 10, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  const subParts = [
    school?.network || 'Rede Pública de Ensino',
    school?.codeCie ? `CIE: ${school.codeCie}` : '',
    school?.city || '',
  ].filter(Boolean);
  doc.text(subParts.join(' • '), pageWidth / 2, 16, { align: 'center' });

  if (school?.address || school?.phone) {
    doc.setFontSize(7.5);
    doc.text(
      [school?.address, school?.phone ? `Tel: ${school.phone}` : ''].filter(Boolean).join(' • '),
      pageWidth / 2,
      21.5,
      { align: 'center' }
    );
  }

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.text(title.toUpperCase(), pageWidth / 2, 36, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(subtitle, pageWidth / 2, 42, { align: 'center' });

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.4);
  doc.line(margin, 46, pageWidth - margin, 46);

  return 53;
}

/**
 * 1) PDF OFICIAL: "Convocação Oficial de Responsável"
 * Inclui data/hora agendada, local e canhoto destacável de protocolo de entrega na parte inferior.
 */
export function generateOfficialGuardianSummonsPdf(params: {
  school?: School | null;
  caseItem: InterventionCase;
  student?: Student | null;
  currentUser?: UserSession | null;
  meetingDate: string; // YYYY-MM-DD
  meetingTime: string; // HH:MM
  meetingLocation?: string;
  customNote?: string;
}): void {
  const {
    school,
    caseItem,
    student,
    currentUser,
    meetingDate,
    meetingTime,
    meetingLocation,
    customNote,
  } = params;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 18;
  const maxWidth = pageWidth - margin * 2;
  const todayBr = new Date().toLocaleDateString('pt-BR');
  const meetingDateBr = formatDateBrShort(meetingDate);
  const locationLabel = (meetingLocation || 'Sala da Coordenação Pedagógica / Direção Escolar').trim();

  const studentName = student?.name || caseItem.studentName;
  const studentRa = student?.ra || 'S/N';
  const studentClass = student?.className || caseItem.className;
  const guardianName = student?.guardianName || caseItem.guardianName || 'Responsável Legal';
  const attendanceRate = student?.attendanceRate;
  const consecutiveAbsences = student?.consecutiveAbsences;

  let y = drawSchoolHeader(
    doc,
    school,
    'Convocação Oficial de Responsável',
    'Programa de Busca Ativa Escolar — Acompanhamento de Assiduidade (LDB Art. 24 e ECA Art. 56)'
  );

  // Quadro de agendamento em destaque
  doc.setFillColor(238, 242, 255);
  doc.setDrawColor(165, 180, 252);
  doc.roundedRect(margin, y, maxWidth, 26, 2.5, 2.5, 'FD');

  doc.setTextColor(49, 46, 129);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('AGENDAMENTO DA REUNIÃO PRESENCIAL', margin + 4, y + 6.5);

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(`Data: ${meetingDateBr}`, margin + 4, y + 14);
  doc.text(`Horário: ${meetingTime || '09:00'}`, margin + maxWidth * 0.42, y + 14);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Local: ${locationLabel}`, margin + 4, y + 21);

  y += 33;

  // Identificação do Estudante
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, maxWidth, 25, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(`Responsável: ${guardianName}`, margin + 4, y + 7);
  doc.setFont('helvetica', 'normal');
  doc.text(`Estudante: ${studentName}`, margin + 4, y + 13.5);
  doc.text(`RA: ${studentRa}`, pageWidth - margin - 4, y + 13.5, { align: 'right' });
  doc.text(`Turma: ${studentClass}`, margin + 4, y + 20);
  if (typeof attendanceRate === 'number') {
    doc.text(
      `Frequência atual: ${attendanceRate}%${
        typeof consecutiveAbsences === 'number' && consecutiveAbsences > 0
          ? ` (${consecutiveAbsences} faltas seguidas)`
          : ''
      }`,
      pageWidth - margin - 4,
      y + 20,
      { align: 'right' }
    );
  }

  y += 33;

  // Corpo da Convocação
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);

  const p1 = `Prezado(a) Sr.(a) ${guardianName},`;
  doc.setFont('helvetica', 'bold');
  doc.text(p1, margin, y);
  y += 7;

  doc.setFont('helvetica', 'normal');
  const p2 = `A Equipe Gestora da ${
    school?.name || 'Unidade Escolar'
  } convoca Vossa Senhoria para comparecimento presencial obrigatório no dia ${meetingDateBr}, às ${
    meetingTime || '09:00'
  }, na ${locationLabel}, a fim de tratar de assuntos urgentes referentes à frequência escolar, rendimento pedagógico e garantia do direito à aprendizagem do(a) estudante ${studentName} (${studentClass}).`;
  const lines2 = doc.splitTextToSize(p2, maxWidth);
  doc.text(lines2, margin, y, { lineHeightFactor: 1.45 });
  y += lines2.length * 5.8 + 5;

  const p3 =
    customNote?.trim() ||
    `Motivo do acompanhamento: ${
      caseItem.reason || 'Infrequência escolar registrada pela equipe de Busca Ativa.'
    } Caso possua atestados médicos ou justificativas formais, solicitamos trazê-los na reunião.`;
  const lines3 = doc.splitTextToSize(p3, maxWidth);
  doc.text(lines3, margin, y, { lineHeightFactor: 1.45 });
  y += lines3.length * 5.8 + 5;

  const p4 =
    'Ressaltamos que, em conformidade com a LDB nº 9.394/1996 (Art. 24, VI — exigência mínima de 75% de frequência) e com o Estatuto da Criança e do Adolescente (ECA, Art. 56), o não comparecimento injustificado ou a persistência das ausências poderá ensejar o encaminhamento formal do caso ao Conselho Tutelar e à Rede de Proteção.';
  const lines4 = doc.splitTextToSize(p4, maxWidth);
  doc.text(lines4, margin, y, { lineHeightFactor: 1.45 });
  y += lines4.length * 5.8 + 9;

  // Local, data e assinatura da escola
  const cityPrefix = school?.city ? `${school.city}, ` : '';
  doc.setFontSize(9.5);
  doc.text(`${cityPrefix}${todayBr}.`, pageWidth - margin, y, { align: 'right' });

  y += 16;
  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.35);
  doc.line(pageWidth / 2 - 42, y, pageWidth / 2 + 42, y);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(
    currentUser?.name || school?.directorName || caseItem.assignedPedagogue || 'Direção / Coordenação Escolar',
    pageWidth / 2,
    y + 5,
    { align: 'center' }
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(currentUser?.roleLabel || 'Equipe Gestora / PAAC — Busca Ativa Escolar', pageWidth / 2, y + 9.5, {
    align: 'center',
  });

  // =========================================================================
  // CANHOTO DESTACÁVEL DE PROTOCOLO DE ENTREGA (Parte Inferior da Página A4)
  // =========================================================================
  const tearY = Math.max(y + 18, pageHeight - 74);

  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.3);
  // Linha tracejada manual para recorte
  for (let x = margin; x < pageWidth - margin; x += 4) {
    doc.line(x, tearY, Math.min(x + 2.2, pageWidth - margin), tearY);
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text('✂ RECORTE AQUI — CANHOTO DE PROTOCOLO DE ENTREGA (ARQUIVO DA ESCOLA)', pageWidth / 2, tearY - 2, {
    align: 'center',
  });

  const stubY = tearY + 5;
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(148, 163, 184);
  doc.roundedRect(margin, stubY, maxWidth, 56, 2, 2, 'FD');

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(
    `PROTOCOLO DE RECEBIMENTO — CONVOCAÇÃO OFICIAL (${(school?.name || 'UNIDADE ESCOLAR').slice(0, 42)})`,
    margin + 4,
    stubY + 6.5
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Estudante: ${studentName} • RA: ${studentRa} • Turma: ${studentClass}`, margin + 4, stubY + 13);
  doc.text(
    `Reunião Agendada: ${meetingDateBr} às ${meetingTime || '09:00'} • Local: ${locationLabel.slice(0, 44)}`,
    margin + 4,
    stubY + 19
  );
  doc.text(
    `Declaro ter recebido a 1ª via da Convocação Oficial para comparecimento na data e horário acima.`,
    margin + 4,
    stubY + 25.5
  );

  doc.text('Recebido em: ____ / ____ / ________', margin + 4, stubY + 34);
  doc.text('RG / CPF do Recebedor: ______________________________', margin + 68, stubY + 34);

  // Linhas de assinatura do canhoto
  const sigY = stubY + 46;
  doc.setDrawColor(100, 116, 139);
  doc.line(margin + 4, sigY, margin + maxWidth * 0.47, sigY);
  doc.line(margin + maxWidth * 0.53, sigY, pageWidth - margin - 4, sigY);

  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Assinatura do Responsável (${guardianName.slice(0, 26)})`, margin + maxWidth * 0.25, sigY + 4.5, {
    align: 'center',
  });
  doc.text('Responsável pela Entrega (Escola / AOE / PAAC)', margin + maxWidth * 0.76, sigY + 4.5, {
    align: 'center',
  });

  doc.save(
    `convocacao_oficial_${sanitizeFileSlug(studentName)}_${new Date().toISOString().slice(0, 10)}.pdf`
  );
}

export interface ChronologicalAttemptItem {
  dateIso: string;
  dateLabel: string;
  channel: string;
  summary: string;
  result: string;
  author: string;
}

/**
 * 2) PDF OFICIAL: "Ofício de Encaminhamento ao Conselho Tutelar"
 * Puxa automaticamente a ficha do estudante, percentual de frequência e lista cronológica
 * completa de todas as tentativas de contato, mensagens WhatsApp e reuniões realizadas pela escola.
 */
export function generateTutelaryCouncilReferralPdf(params: {
  school?: School | null;
  caseItem: InterventionCase;
  student?: Student | null;
  alerts?: ParentAlert[];
  currentUser?: UserSession | null;
  attendanceStats?: {
    attendanceRate: number;
    totalAbsences: number;
    consecutiveAbsences: number;
    effectiveSchoolDays?: number;
  };
  tratativas?: { data: string; tratativa: string; mediador?: string }[];
  oficioNumber?: string;
}): void {
  const {
    school,
    caseItem,
    student,
    alerts = [],
    currentUser,
    attendanceStats,
    tratativas = [],
    oficioNumber,
  } = params;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 16;
  const maxWidth = pageWidth - margin * 2;
  const todayBr = new Date().toLocaleDateString('pt-BR');
  const year = student?.anoLetivo || caseItem.anoLetivo || new Date().getFullYear();

  const studentName = student?.name || caseItem.studentName;
  const studentRa = student?.ra || 'Não informado';
  const studentClass = student?.className || caseItem.className;
  const guardianName = student?.guardianName || caseItem.guardianName || 'Não informado';
  const guardianPhone = student?.guardianPhone || caseItem.guardianPhone || 'Não informado';
  const address = [student?.address, student?.neighborhood].filter(Boolean).join(' — ') || 'Não informado';
  const freqRate =
    attendanceStats?.attendanceRate ?? student?.attendanceRate ?? 0;
  const totalAbs =
    attendanceStats?.totalAbsences ?? student?.totalAbsences ?? 0;
  const consecAbs =
    attendanceStats?.consecutiveAbsences ?? student?.consecutiveAbsences ?? 0;

  let y = drawSchoolHeader(
    doc,
    school,
    'Ofício de Encaminhamento ao Conselho Tutelar',
    'Comunicação Formal por Infrequência Reiterada — ECA (Art. 56, II) • LDB (Art. 24) • Res. SEDUC 39/2023'
  );

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - 20) {
      doc.addPage();
      y = 20;
    }
  };

  // Cabeçalho do Ofício
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  const ofNum = oficioNumber?.trim() || `Ofício Busca Ativa nº ____/${year}`;
  doc.text(ofNum, margin, y);
  doc.setFont('helvetica', 'normal');
  doc.text(`${school?.city ? `${school.city}, ` : ''}${todayBr}`, pageWidth - margin, y, {
    align: 'right',
  });
  y += 6.5;

  doc.setFont('helvetica', 'bold');
  doc.text('Ao Conselho Tutelar Municipal / Rede de Proteção à Criança e ao Adolescente', margin, y);
  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  const introText = `Assunto: Encaminhamento por infrequência escolar reiterada e esgotamento dos recursos escolares — Estudante ${studentName} (${studentClass}).`;
  const introLines = doc.splitTextToSize(introText, maxWidth);
  doc.text(introLines, margin, y);
  y += introLines.length * 4.8 + 4;

  // Seção 1: Ficha do Estudante & Indicadores
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, maxWidth, 39, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.setTextColor(30, 41, 59);
  doc.text('1. IDENTIFICAÇÃO DO ESTUDANTE E SITUAÇÃO DE FREQUÊNCIA', margin + 3.5, y + 6);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Estudante: ${studentName}`, margin + 3.5, y + 12);
  doc.text(`RA: ${studentRa}`, pageWidth - margin - 3.5, y + 12, { align: 'right' });
  doc.text(
    `Turma: ${studentClass}${student?.tutor ? ` • Tutor(a) PEI: ${student.tutor}` : ''}`,
    margin + 3.5,
    y + 17.5
  );
  doc.text(`Ano Letivo: ${year}`, pageWidth - margin - 3.5, y + 17.5, { align: 'right' });
  doc.text(
    `Responsável: ${guardianName} (${student?.guardianRelationship || 'Responsável'})`,
    margin + 3.5,
    y + 23
  );
  doc.text(`Telefone: ${guardianPhone}`, pageWidth - margin - 3.5, y + 23, { align: 'right' });
  doc.text(`Endereço: ${address.slice(0, 88)}`, margin + 3.5, y + 28.5);

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(159, 18, 57);
  doc.text(
    `Frequência Atual: ${Number(freqRate).toFixed(1)}% (mínimo legal 75%) • Faltas Acumuladas: ${totalAbs} • Faltas Consecutivas: ${consecAbs}`,
    margin + 3.5,
    y + 34.5
  );

  y += 45;

  // Seção 2: Fundamentação e Motivo
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('2. RELATO SINTÉTICO E ESGOTAMENTO DOS RECURSOS ESCOLARES', margin, y);
  y += 5.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  const body = `Em cumprimento ao Art. 56, inciso II, do Estatuto da Criança e do Adolescente (Lei nº 8.069/1990) e ao Art. 12, inciso VIII, da LDB nº 9.394/1996, comunicamos que o(a) estudante acima qualificado(a) apresenta quadro de infrequência escolar reiterada, encontrando-se atualmente com ${Number(
    freqRate
  ).toFixed(1)}% de frequência (${totalAbs} falta(s) acumulada(s) e ${consecAbs} consecutiva(s)). Motivo registrado no caso: ${
    caseItem.reason || 'Ausências injustificadas consecutivas sem regularização após contatos escolares.'
  }`;
  const bodyLines = doc.splitTextToSize(body, maxWidth);
  doc.text(bodyLines, margin, y, { lineHeightFactor: 1.4 });
  y += bodyLines.length * 4.9 + 5;

  // Monta linha do tempo cronológica completa (Alertas WhatsApp + ActionLog + Tratativas)
  const timeline: ChronologicalAttemptItem[] = [];

  const studentAlerts = alerts.filter(a => a.studentId === caseItem.studentId);
  for (const alt of studentAlerts) {
    const iso = normalizeCalendarDate(alt.sentAt) || '0000-00-00';
    const dt = alt.sentAt ? new Date(alt.sentAt) : null;
    const timeStr =
      dt && !Number.isNaN(dt.getTime())
        ? ` ${dt.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`
        : '';
    timeline.push({
      dateIso: iso,
      dateLabel: `${formatDateBrShort(alt.sentAt)}${timeStr}`,
      channel:
        alt.channel === 'whatsapp'
          ? 'WhatsApp'
          : alt.channel === 'ligacao'
          ? 'Ligação'
          : alt.channel === 'sms'
          ? 'SMS'
          : 'Comunicado',
      summary: `${alt.triggerLabel || 'Aviso de Frequência'}: ${(alt.messageContent || '').slice(0, 140)}`,
      result: alt.guardianFeedback
        ? `Retorno da família: "${alt.guardianFeedback}"`
        : `Status do envio: ${(alt.status || 'enviado').toUpperCase()}`,
      author: 'Busca Ativa / AOE',
    });
  }

  for (const act of caseItem.actionLog || []) {
    const iso = normalizeCalendarDate(act.date) || '0000-00-00';
    timeline.push({
      dateIso: iso,
      dateLabel: formatDateBrShort(act.date),
      channel: 'Intervenção',
      summary: `${act.action}${act.notes ? ` — ${act.notes}` : ''}`,
      result: act.result || 'Registrado no prontuário',
      author: act.author || caseItem.assignedPedagogue || 'PAAC / Gestão',
    });
  }

  for (const tr of tratativas) {
    const iso = normalizeCalendarDate(tr.data) || '0000-00-00';
    timeline.push({
      dateIso: iso,
      dateLabel: formatDateBrShort(tr.data),
      channel: 'Reunião / Ata',
      summary: tr.tratativa,
      result: 'Ata de atendimento registrada',
      author: tr.mediador || 'Equipe Gestora',
    });
  }

  // Ordem cronológica ascendente (da primeira tentativa até a mais recente)
  timeline.sort((a, b) => a.dateIso.localeCompare(b.dateIso));

  // Seção 3: Lista Cronológica Completa de Tentativas
  ensureSpace(22);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `3. HISTÓRICO CRONOLÓGICO DE CONTATOS, MENSAGENS E REUNIÕES (${timeline.length} REGISTRO${
      timeline.length === 1 ? '' : 'S'
    })`,
    margin,
    y
  );
  y += 5.5;

  if (timeline.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      'Nenhuma tentativa prévia registrada no sistema até a emissão deste ofício.',
      margin,
      y + 3
    );
    y += 10;
  } else {
    // Cabeçalho da tabela
    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.rect(margin, y, maxWidth, 7, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(51, 65, 85);
    doc.text('DATA', margin + 2, y + 4.8);
    doc.text('CANAL / TIPO', margin + 26, y + 4.8);
    doc.text('DESCRIÇÃO DA TENTATIVA E DEVOLUTIVA', margin + 52, y + 4.8);
    y += 7;

    for (const row of timeline) {
      const descText = `${row.summary}\nResultado: ${row.result} (Por: ${row.author})`;
      const wrappedDesc = doc.splitTextToSize(descText, maxWidth - 54);
      const rowHeight = Math.max(10, wrappedDesc.length * 4 + 3.5);

      ensureSpace(rowHeight + 4);

      doc.setDrawColor(226, 232, 240);
      doc.rect(margin, y, maxWidth, rowHeight);

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.5);
      doc.setTextColor(15, 23, 42);
      doc.text(row.dateLabel.slice(0, 16), margin + 2, y + 4.5);

      doc.setFont('helvetica', 'bold');
      doc.setTextColor(67, 56, 202);
      doc.text(row.channel.slice(0, 14), margin + 26, y + 4.5);

      doc.setFont('helvetica', 'normal');
      doc.setTextColor(30, 41, 59);
      doc.text(wrappedDesc, margin + 52, y + 4.5, { lineHeightFactor: 1.25 });

      y += rowHeight;
    }
    y += 5;
  }

  // Solicitação final e assinaturas
  ensureSpace(44);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(30, 41, 59);
  const closing =
    'Diante do exposto, solicitamos a intervenção e o acompanhamento deste Conselho Tutelar junto à família, visando assegurar o retorno imediato e a permanência escolar do(a) estudante. Colocamo-nos à disposição para quaisquer informações complementares.';
  const closingLines = doc.splitTextToSize(closing, maxWidth);
  doc.text(closingLines, margin, y, { lineHeightFactor: 1.4 });
  y += closingLines.length * 4.8 + 14;

  const leftCenter = margin + maxWidth * 0.25;
  const rightCenter = margin + maxWidth * 0.75;
  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.35);
  doc.line(margin + 4, y, margin + maxWidth * 0.46, y);
  doc.line(margin + maxWidth * 0.54, y, pageWidth - margin - 4, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(school?.directorName || 'Direção Escolar', leftCenter, y + 5, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text('Diretor(a) de Escola / Carimbo', leftCenter, y + 9.2, { align: 'center' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(
    currentUser?.name || caseItem.assignedPedagogue || 'Coordenação Pedagógica / PAAC',
    rightCenter,
    y + 5,
    { align: 'center' }
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(currentUser?.roleLabel || 'Responsável pela Busca Ativa', rightCenter, y + 9.2, {
    align: 'center',
  });

  // Rodapé em todas as páginas
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFontSize(7.5);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Documento Oficial — ${school?.name || 'Unidade Escolar'} • Emitido em ${new Date().toLocaleString(
        'pt-BR'
      )} • Página ${p}/${totalPages}`,
      pageWidth / 2,
      pageHeight - 8,
      { align: 'center' }
    );
  }

  doc.save(
    `oficio_conselho_tutelar_${sanitizeFileSlug(studentName)}_${new Date().toISOString().slice(0, 10)}.pdf`
  );
}
