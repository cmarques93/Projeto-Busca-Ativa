import { jsPDF } from 'jspdf';
import type { School, Student, UserSession } from '../types';
import type { PredictiveRiskEvaluation } from './studentRiskUtils';
import { formatDateBr as sharedFormatDateBr } from './dateUtils';

function sanitizeFileSlug(text: string): string {
  return String(text || 'estudante')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 48);
}

function formatDateBr(isoOrBr?: string): string {
  return sharedFormatDateBr(isoOrBr, true);
}

function drawInstitutionalHeader(
  doc: jsPDF,
  school: School | undefined | null,
  documentTitle: string,
  subtitle: string
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 18;

  // Faixa superior sóbria institucional
  doc.setFillColor(30, 41, 59); // slate-800
  doc.rect(0, 0, pageWidth, 26, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text(
    (school?.name || 'UNIDADE ESCOLAR').toUpperCase(),
    pageWidth / 2,
    11,
    { align: 'center' }
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const subParts = [
    school?.network || 'Rede Pública de Ensino',
    school?.codeCie ? `CIE: ${school.codeCie}` : '',
    school?.city || '',
  ].filter(Boolean);
  doc.text(subParts.join(' • '), pageWidth / 2, 17, { align: 'center' });

  if (school?.address || school?.phone) {
    doc.setFontSize(7.5);
    doc.text(
      [school?.address, school?.phone ? `Tel: ${school.phone}` : ''].filter(Boolean).join(' • '),
      pageWidth / 2,
      22.5,
      { align: 'center' }
    );
  }

  // Título do documento
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(documentTitle.toUpperCase(), pageWidth / 2, 40, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(71, 85, 105);
  doc.text(subtitle, pageWidth / 2, 46.5, { align: 'center' });

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.4);
  doc.line(margin, 51, pageWidth - margin, 51);

  return 59;
}

/**
 * Gera e baixa em PDF a "Declaração de Comparecimento do Responsável".
 */
export function generateGuardianAttendanceDeclarationPdf(params: {
  school?: School | null;
  student: Student;
  currentUser?: UserSession | null;
  guardianName?: string;
  guardianDocument?: string;
  meetingDate?: string;
  arrivalTime?: string;
  departureTime?: string;
  reason?: string;
}): void {
  const {
    school,
    student,
    currentUser,
    guardianName,
    guardianDocument,
    meetingDate,
    arrivalTime,
    departureTime,
    reason,
  } = params;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 20;
  const maxWidth = pageWidth - margin * 2;

  let y = drawInstitutionalHeader(
    doc,
    school,
    'Declaração de Comparecimento do Responsável',
    'Documento oficial comprobatório para fins trabalhistas e registro escolar'
  );

  const respName = (guardianName || student.guardianName || 'Responsável Legal').trim();
  const respRel = (student.guardianRelationship || 'Responsável').trim();
  const dateStr = formatDateBr(meetingDate);
  const timeRange =
    arrivalTime && departureTime
      ? `no período das ${arrivalTime} às ${departureTime}`
      : arrivalTime
      ? `a partir das ${arrivalTime}`
      : 'no expediente escolar desta data';
  const reasonText =
    (reason || '').trim() ||
    'tratar de assuntos pedagógicos e de acompanhamento da frequência escolar';

  // Quadro resumo do atendimento
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, maxWidth, 34, 2.5, 2.5, 'FD');

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('DADOS DO ATENDIMENTO', margin + 4, y + 6.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Responsável: ${respName} (${respRel})`, margin + 4, y + 13);
  if (guardianDocument?.trim()) {
    doc.text(`Documento (RG/CPF): ${guardianDocument.trim()}`, pageWidth - margin - 4, y + 13, {
      align: 'right',
    });
  }
  doc.text(`Estudante: ${student.name}`, margin + 4, y + 19.5);
  doc.text(`RA: ${student.ra || 'S/N'}`, pageWidth - margin - 4, y + 19.5, { align: 'right' });
  doc.text(
    `Turma: ${student.previousClassName || student.className || '—'}`,
    margin + 4,
    y + 26
  );
  doc.text(`Data do Comparecimento: ${dateStr}`, pageWidth - margin - 4, y + 26, {
    align: 'right',
  });

  y += 46;

  // Texto principal da declaração
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);

  const docParagraph1 = `Declaramos, para os devidos fins que se fizerem necessários, que o(a) Sr.(a) ${respName}${
    guardianDocument?.trim() ? `, portador(a) do documento ${guardianDocument.trim()}` : ''
  }, na condição de ${respRel} pelo(a) estudante ${student.name} (RA: ${
    student.ra || 'S/N'
  }), regularmente matriculado(a) na turma ${
    student.previousClassName || student.className || '—'
  } desta unidade escolar (${
    school?.name || 'Unidade Escolar'
  }), compareceu a esta instituição no dia ${dateStr}, ${timeRange}, para ${reasonText}.`;

  const lines1 = doc.splitTextToSize(docParagraph1, maxWidth);
  doc.text(lines1, margin, y, { lineHeightFactor: 1.5 });
  y += lines1.length * 6.4 + 8;

  const docParagraph2 =
    'A presente declaração é emitida a pedido do(a) interessado(a), expressando a verdade dos registros escolares e podendo ser confirmada junto à Secretaria ou Equipe Gestora desta unidade.';
  const lines2 = doc.splitTextToSize(docParagraph2, maxWidth);
  doc.text(lines2, margin, y, { lineHeightFactor: 1.5 });
  y += lines2.length * 6.4 + 16;

  // Local e data
  const cityPrefix = school?.city ? `${school.city}, ` : '';
  doc.setFontSize(10.5);
  doc.text(`${cityPrefix}${dateStr}.`, pageWidth - margin, y, { align: 'right' });

  // Bloco de assinaturas
  y += 30;
  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.35);

  // Assinatura Escola
  const leftCenter = margin + maxWidth * 0.25;
  const rightCenter = margin + maxWidth * 0.75;
  doc.line(margin + 4, y, margin + maxWidth * 0.46, y);
  doc.line(margin + maxWidth * 0.54, y, pageWidth - margin - 4, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(currentUser?.name || school?.directorName || 'Direção / Coordenação Escolar', leftCenter, y + 5.5, {
    align: 'center',
  });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text(currentUser?.roleLabel || 'Equipe Gestora / Carimbo da Escola', leftCenter, y + 10, {
    align: 'center',
  });

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(respName, rightCenter, y + 5.5, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text('Assinatura do(a) Responsável', rightCenter, y + 10, { align: 'center' });

  // Rodapé
  const pageHeight = doc.internal.pageSize.getHeight();
  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text(
    `Emitido eletronicamente em ${new Date().toLocaleString('pt-BR')} • ${school?.name || 'Gestão Escolar'}`,
    pageWidth / 2,
    pageHeight - 12,
    { align: 'center' }
  );

  doc.save(`declaracao_comparecimento_${sanitizeFileSlug(student.name)}_${new Date().toISOString().slice(0, 10)}.pdf`);
}

/**
 * Gera e baixa em PDF o "Termo de Ciência de Frequência Escolar".
 */
export function generateFrequencyAwarenessTermPdf(params: {
  school?: School | null;
  student: Student;
  currentUser?: UserSession | null;
  stats: {
    attendanceRate: number;
    totalAbsences: number;
    consecutiveAbsences: number;
    effectiveSchoolDays: number;
  };
  riskEvaluation: PredictiveRiskEvaluation;
}): void {
  const { school, student, currentUser, stats, riskEvaluation } = params;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 18;
  const maxWidth = pageWidth - margin * 2;
  const todayBr = new Date().toLocaleDateString('pt-BR');

  let y = drawInstitutionalHeader(
    doc,
    school,
    'Termo de Ciência de Frequência Escolar',
    'Acompanhamento Preventivo e Busca Ativa Escolar (LDB Art. 24 e ECA Art. 56)'
  );

  // Bloco Identificação do Estudante
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, maxWidth, 32, 2.5, 2.5, 'FD');

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('1. IDENTIFICAÇÃO DO ESTUDANTE E RESPONSÁVEL', margin + 4, y + 6.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Estudante: ${student.name}`, margin + 4, y + 13);
  doc.text(`RA: ${student.ra || 'S/N'}`, pageWidth - margin - 4, y + 13, { align: 'right' });
  doc.text(
    `Turma: ${student.previousClassName || student.className || '—'}${
      student.tutor ? ` • Tutor(a): ${student.tutor}` : ''
    }`,
    margin + 4,
    y + 19.5
  );
  doc.text(`Ano Letivo: ${student.anoLetivo || new Date().getFullYear()}`, pageWidth - margin - 4, y + 19.5, {
    align: 'right',
  });
  doc.text(
    `Responsável: ${student.guardianName || 'Não informado'} (${
      student.guardianRelationship || 'Responsável'
    })`,
    margin + 4,
    y + 26
  );
  doc.text(`Telefone: ${student.guardianPhone || '—'}`, pageWidth - margin - 4, y + 26, {
    align: 'right',
  });

  y += 38;

  // Bloco Indicadores de Assiduidade e Risco
  doc.setFillColor(255, 251, 235);
  doc.setDrawColor(253, 230, 138);
  doc.roundedRect(margin, y, maxWidth, 36, 2.5, 2.5, 'FD');

  doc.setTextColor(120, 53, 15);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(
    `2. SITUAÇÃO ATUAL DE FREQUÊNCIA E INDICADORES (${riskEvaluation.label.toUpperCase()} — ${riskEvaluation.score}/100)`,
    margin + 4,
    y + 6.5
  );

  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(
    `• Taxa de Frequência Atual: ${stats.attendanceRate.toFixed(1)}% (mínimo legal exigido: 75%)`,
    margin + 4,
    y + 13.5
  );
  doc.text(
    `• Faltas Acumuladas: ${stats.totalAbsences} ausência(s) em ${stats.effectiveSchoolDays} dias letivos • Faltas Consecutivas: ${stats.consecutiveAbsences}`,
    margin + 4,
    y + 19.5
  );
  doc.text(
    `• Entradas & Saídas: ${riskEvaluation.earlyExitsCount} saída(s) antecipada(s) e ${riskEvaluation.lateEntriesCount} atraso(s) • Ocorrências recentes: ${riskEvaluation.recentOccurrencesCount}`,
    margin + 4,
    y + 25.5
  );
  const sinteseInd = riskEvaluation.indicators.find(i => i.id === 'sintese');
  doc.text(
    `• Síntese Bimestral: ${sinteseInd ? sinteseInd.detail : 'Sem pendências registradas'}`,
    margin + 4,
    y + 31.5
  );

  y += 44;

  // Texto formal de ciência e compromisso
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('3. DECLARAÇÃO DE CIÊNCIA E COMPROMISSO FAMILIAR', margin, y);
  y += 6.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  const body1 = `Eu, ${
    student.guardianName || '__________________________________________'
  }, responsável legal pelo(a) estudante ${student.name} (RA: ${
    student.ra || 'S/N'
  }), declaro ter tomado ciência formal nesta data (${todayBr}) da situação de frequência escolar e dos indicadores pedagógicos acima descritos, conforme acompanhamento da unidade escolar ${
    school?.name || ''
  }.`;

  const lines1 = doc.splitTextToSize(body1, maxWidth);
  doc.text(lines1, margin, y, { lineHeightFactor: 1.45 });
  y += lines1.length * 5.8 + 5;

  const body2 =
    'Declaro ainda estar ciente de que, nos termos do Art. 24, inciso VI, da Lei de Diretrizes e Bases da Educação Nacional (LDB nº 9.394/1996), é exigida frequência mínima de 75% do total de horas letivas para aprovação, bem como de que a escola tem o dever legal (ECA, Art. 56) de comunicar ao Conselho Tutelar os casos de reiteração de faltas injustificadas e de evasão escolar, esgotados os recursos escolares.';
  const lines2 = doc.splitTextToSize(body2, maxWidth);
  doc.text(lines2, margin, y, { lineHeightFactor: 1.45 });
  y += lines2.length * 5.8 + 5;

  const body3 =
    'Comprometo-me a acompanhar diariamente a assiduidade e pontualidade do(a) estudante, comunicar prontamente à escola eventuais motivos de saúde ou força maior (apresentando atestado médico quando houver) e participar das ações de apoio e compensação de ausências orientadas pela Equipe Gestora.';
  const lines3 = doc.splitTextToSize(body3, maxWidth);
  doc.text(lines3, margin, y, { lineHeightFactor: 1.45 });
  y += lines3.length * 5.8 + 8;

  // Espaço para observações / combinados da reunião
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('Combinados / Encaminhamentos registrados no atendimento:', margin, y);
  y += 4;
  doc.setDrawColor(203, 213, 225);
  doc.rect(margin, y, maxWidth, 18);
  y += 26;

  // Local e data
  const cityPrefix = school?.city ? `${school.city}, ` : '';
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`${cityPrefix}${todayBr}.`, pageWidth - margin, y, { align: 'right' });

  // Assinaturas
  y += 20;
  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.35);
  const leftCenter = margin + maxWidth * 0.24;
  const rightCenter = margin + maxWidth * 0.76;
  doc.line(margin + 2, y, margin + maxWidth * 0.46, y);
  doc.line(margin + maxWidth * 0.54, y, pageWidth - margin - 2, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(student.guardianName || 'Responsável Legal', leftCenter, y + 5, { align: 'center' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text('Assinatura do(a) Responsável (RG/CPF)', leftCenter, y + 9.5, { align: 'center' });

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(currentUser?.name || school?.directorName || 'Equipe Gestora / PAAC', rightCenter, y + 5, {
    align: 'center',
  });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(currentUser?.roleLabel || 'Representante da Unidade Escolar', rightCenter, y + 9.5, {
    align: 'center',
  });

  // Rodapé
  const pageHeight = doc.internal.pageSize.getHeight();
  doc.setFontSize(7.5);
  doc.setTextColor(148, 163, 184);
  doc.text(
    `Emitido eletronicamente em ${new Date().toLocaleString('pt-BR')} • ${school?.name || 'Gestão Escolar'}`,
    pageWidth / 2,
    pageHeight - 10,
    { align: 'center' }
  );

  doc.save(`termo_ciencia_frequencia_${sanitizeFileSlug(student.name)}_${new Date().toISOString().slice(0, 10)}.pdf`);
}
