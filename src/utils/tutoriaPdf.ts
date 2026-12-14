import { jsPDF } from 'jspdf';
import type { School, Student, TutoriaDimensao, TutoriaRegistro, UserSession } from '../types';
import { canViewConfidentialTutoria } from '../types';
import { formatDateBr } from './dateUtils';

const DIMENSAO_LABELS: Record<TutoriaDimensao, string> = {
  pessoal: 'Pessoal',
  academica: 'Acadêmica',
  profissional: 'Profissional',
};

function sanitizeSlug(text: string): string {
  return String(text || 'estudante')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase()
    .slice(0, 48);
}

export function exportTutoriaStudentPdf(params: {
  school?: School | null;
  student: Student;
  records: TutoriaRegistro[];
  currentUser?: UserSession | null;
  anoLetivo: number;
  attendanceRate?: number;
  ocorrenciasCount?: number;
  mediaGeral?: number | null;
}): void {
  const {
    school,
    student,
    records,
    currentUser,
    anoLetivo,
    attendanceRate,
    ocorrenciasCount,
    mediaGeral,
  } = params;

  const visibleRecords = records
    .filter(r => canViewConfidentialTutoria(r, currentUser))
    .sort((a, b) => String(b.data || '').localeCompare(String(a.data || '')));

  const latestProjetoVida =
    visibleRecords.find(r => r.metaProjetoVida && r.metaProjetoVida.trim())?.metaProjetoVida?.trim() ||
    'Ainda não registrada no acompanhamento de tutoria.';

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 16;
  const maxWidth = pageWidth - margin * 2;

  const drawHeader = () => {
    doc.setFillColor(30, 41, 59);
    doc.rect(0, 0, pageWidth, 24, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.text((school?.name || 'UNIDADE ESCOLAR').toUpperCase(), pageWidth / 2, 10, {
      align: 'center',
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    const subParts = [
      school?.network || 'Programa Ensino Integral (PEI)',
      school?.codeCie ? `CIE: ${school.codeCie}` : '',
      school?.city || '',
    ].filter(Boolean);
    doc.text(subParts.join(' • '), pageWidth / 2, 16, { align: 'center' });

    if (school?.address || school?.phone) {
      doc.setFontSize(7);
      doc.text(
        [school?.address, school?.phone ? `Tel: ${school.phone}` : ''].filter(Boolean).join(' • '),
        pageWidth / 2,
        21,
        { align: 'center' }
      );
    }
  };

  drawHeader();

  let y = 34;
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.text('FICHA DE ACOMPANHAMENTO DE TUTORIA PEI', pageWidth / 2, y, { align: 'center' });

  y += 5.5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Ano Letivo ${anoLetivo} • Emitido em ${new Date().toLocaleDateString('pt-BR')}`,
    pageWidth / 2,
    y,
    { align: 'center' }
  );

  y += 5;
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.35);
  doc.line(margin, y, pageWidth - margin, y);
  y += 6;

  // Bloco de Identificação do Estudante e Tutor
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(margin, y, maxWidth, 26, 2, 2, 'FD');

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text(`Estudante: ${student.name}`, margin + 4, y + 6.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  doc.text(`Turma: ${student.className || '—'}   •   RA: ${student.ra || '—'}`, margin + 4, y + 12.5);
  doc.text(
    `Professor(a) Tutor(a): ${student.tutor || visibleRecords[0]?.tutorName || 'Não atribuído'}`,
    margin + 4,
    y + 18
  );

  const resumoIndicadores = [
    typeof attendanceRate === 'number' ? `Frequência: ${attendanceRate.toFixed(0)}%` : '',
    typeof ocorrenciasCount === 'number' ? `Ocorrências: ${ocorrenciasCount}` : '',
    typeof mediaGeral === 'number' ? `Média geral: ${mediaGeral.toFixed(1).replace('.', ',')}` : '',
    `Atendimentos: ${visibleRecords.length}`,
  ]
    .filter(Boolean)
    .join('   •   ');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(79, 70, 229);
  doc.text(resumoIndicadores, margin + 4, y + 23.2);

  y += 32;

  // Bloco Projeto de Vida
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('1. PROJETO DE VIDA E METAS DO ESTUDANTE', margin, y);
  y += 4.5;

  const pvLines = doc.splitTextToSize(latestProjetoVida, maxWidth - 8);
  const pvHeight = Math.max(14, pvLines.length * 4.5 + 7);
  doc.setFillColor(238, 242, 255);
  doc.setDrawColor(199, 210, 254);
  doc.roundedRect(margin, y, maxWidth, pvHeight, 2, 2, 'FD');

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(30, 27, 75);
  doc.text(pvLines, margin + 4, y + 6);
  y += pvHeight + 7;

  // Bloco Histórico de Atendimentos
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text(`2. REGISTROS DE ATENDIMENTOS (${visibleRecords.length})`, margin, y);
  y += 5;

  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - 24) {
      doc.addPage();
      drawHeader();
      y = 32;
    }
  };

  if (visibleRecords.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.8);
    doc.setTextColor(100, 116, 139);
    doc.text('Nenhum atendimento registrado para este estudante neste ano letivo.', margin, y + 4);
    y += 12;
  } else {
    visibleRecords.forEach((rec, index) => {
      const dimLabel = DIMENSAO_LABELS[rec.dimensao] || rec.dimensao;
      const resumoLines = doc.splitTextToSize(`Resumo: ${rec.resumo || '—'}`, maxWidth - 8);
      const combLines = rec.combinados
        ? doc.splitTextToSize(`Combinados: ${rec.combinados}`, maxWidth - 8)
        : [];
      const metaPvLines = rec.metaProjetoVida
        ? doc.splitTextToSize(`Meta Projeto de Vida: ${rec.metaProjetoVida}`, maxWidth - 8)
        : [];

      const bodyLinesCount = resumoLines.length + combLines.length + metaPvLines.length;
      const boxHeight = 13 + bodyLinesCount * 4.2 + (rec.ocorrenciaId ? 4.5 : 0);

      ensureSpace(boxHeight + 4);

      doc.setFillColor(255, 255, 255);
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(margin, y, maxWidth, boxHeight, 1.8, 1.8, 'FD');

      // Cabeçalho do atendimento
      doc.setFillColor(241, 245, 249);
      doc.rect(margin + 0.3, y + 0.3, maxWidth - 0.6, 7, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      doc.setTextColor(15, 23, 42);
      const titleLeft = `#${visibleRecords.length - index} • ${formatDateBr(rec.data)} • Dimensão ${dimLabel}${
        rec.sigiloso ? ' [SIGILOSO]' : ''
      }`;
      doc.text(titleLeft, margin + 3.5, y + 5);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      const rightMeta = [
        rec.tutorName ? `Tutor: ${rec.tutorName}` : '',
        rec.proximoRetorno ? `Retorno: ${formatDateBr(rec.proximoRetorno)}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      if (rightMeta) {
        doc.text(rightMeta, pageWidth - margin - 3.5, y + 5, { align: 'right' });
      }

      let innerY = y + 11.2;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.3);
      doc.setTextColor(30, 41, 59);
      doc.text(resumoLines, margin + 3.5, innerY);
      innerY += resumoLines.length * 4.2;

      if (combLines.length > 0) {
        doc.setTextColor(15, 118, 110);
        doc.text(combLines, margin + 3.5, innerY);
        innerY += combLines.length * 4.2;
      }

      if (metaPvLines.length > 0) {
        doc.setTextColor(67, 56, 202);
        doc.text(metaPvLines, margin + 3.5, innerY);
        innerY += metaPvLines.length * 4.2;
      }

      if (rec.ocorrenciaId) {
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(7.5);
        doc.setTextColor(180, 83, 9);
        doc.text(
          `Acolhimento / mediação conjunta vinculada à ocorrência ${rec.ocorrenciaId}`,
          margin + 3.5,
          innerY
        );
      }

      y += boxHeight + 3.5;
    });
  }

  // Assinaturas oficiais
  ensureSpace(36);
  y += 8;

  const colWidth = (maxWidth - 16) / 2;
  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.3);

  doc.line(margin, y + 10, margin + colWidth, y + 10);
  doc.line(margin + colWidth + 16, y + 10, pageWidth - margin, y + 10);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.2);
  doc.setTextColor(30, 41, 59);
  doc.text(student.name, margin + colWidth / 2, y + 14.5, { align: 'center' });
  doc.text(
    student.tutor || currentUser?.name || 'Professor(a) Tutor(a)',
    margin + colWidth + 16 + colWidth / 2,
    y + 14.5,
    { align: 'center' }
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text('Assinatura do(a) Estudante', margin + colWidth / 2, y + 18.5, { align: 'center' });
  doc.text('Assinatura do(a) Professor(a) Tutor(a)', margin + colWidth + 16 + colWidth / 2, y + 18.5, {
    align: 'center',
  });

  // Assinatura Coordenação / PAAC / Responsável
  y += 26;
  const centerLineW = 76;
  const centerX = (pageWidth - centerLineW) / 2;
  doc.line(centerX, y + 4, centerX + centerLineW, y + 4);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text('Ciência da Coordenação / PAAC ou Responsável Legal', pageWidth / 2, y + 8, {
    align: 'center',
  });

  // Rodapé com numeração de páginas
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Ficha de Acompanhamento de Tutoria PEI • ${student.name} (${student.className}) • Página ${p} de ${totalPages}`,
      pageWidth / 2,
      pageHeight - 8,
      { align: 'center' }
    );
  }

  doc.save(`ficha_tutoria_${sanitizeSlug(student.name)}_${anoLetivo}.pdf`);
}

export function exportTutoriaAtaEscolhaPdf(params: {
  school?: School | null;
  anoLetivo: number;
  ciclo: import('../types').TutoriaCicloConfig;
  vagas: import('../types').TutoriaVaga[];
  escolhas: import('../types').TutoriaEscolha[];
  students: Student[];
  currentUser?: UserSession | null;
}): void {
  const { school, anoLetivo, ciclo, vagas, escolhas, students, currentUser } = params;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 15;
  const maxWidth = pageWidth - margin * 2;

  const drawHeader = () => {
    doc.setFillColor(30, 41, 59);
    doc.rect(0, 0, pageWidth, 23, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text((school?.name || 'UNIDADE ESCOLAR').toUpperCase(), pageWidth / 2, 9.5, {
      align: 'center',
    });

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    const subParts = [
      school?.network || 'Programa Ensino Integral (PEI)',
      school?.codeCie ? `CIE: ${school.codeCie}` : '',
      school?.city || '',
    ].filter(Boolean);
    doc.text(subParts.join(' • '), pageWidth / 2, 15.2, { align: 'center' });
  };

  let y = 31;
  const ensureSpace = (neededMm: number) => {
    if (y + neededMm > pageHeight - 20) {
      doc.addPage();
      drawHeader();
      y = 30;
    }
  };

  drawHeader();

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text('ATA OFICIAL DO DIA DA ESCOLHA DE TUTORES PEI', pageWidth / 2, y, { align: 'center' });

  y += 5;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  const efetivacaoStr = ciclo.finalizadoEm
    ? new Date(ciclo.finalizadoEm).toLocaleString('pt-BR')
    : new Date().toLocaleString('pt-BR');
  doc.text(`Ano Letivo ${anoLetivo} • Efetivação: ${efetivacaoStr}`, pageWidth / 2, y, {
    align: 'center',
  });

  y += 6;
  const activeStudents = students.filter(s => s.status !== 'transferido');
  const semEscolhaCount = Math.max(0, activeStudents.length - escolhas.length);
  const tutoresComEscolha = new Set(escolhas.map(e => e.tutorId)).size;

  // Box de síntese da auditoria
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, maxWidth, 22, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(
    `Validação / Auditoria: ${ciclo.finalizadoPor || currentUser?.name || 'Gestão Escolar'}`,
    margin + 4,
    y + 6.5
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(51, 65, 85);
  doc.text(
    `Vínculos efetivados: ${escolhas.length}   •   Tutores vinculados: ${tutoresComEscolha}   •   Sem escolha: ${semEscolhaCount}`,
    margin + 4,
    y + 12.5
  );
  doc.text(
    `Ajustes pontuais de auditoria: ${escolhas.filter(e => e.status === 'ajustado').length}   •   Total de estudantes ativos: ${activeStudents.length}`,
    margin + 4,
    y + 18
  );

  y += 28;

  // SEÇÃO 1: VÍNCULOS POR PROFESSOR TUTOR
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('1. RELAÇÃO DE VÍNCULOS POR PROFESSOR(A) TUTOR(A)', margin, y);
  y += 5;

  const escolhasPorTutor = new Map<string, import('../types').TutoriaEscolha[]>();
  escolhas.forEach(e => {
    const list = escolhasPorTutor.get(e.tutorId) || [];
    list.push(e);
    escolhasPorTutor.set(e.tutorId, list);
  });

  const orderedTutors = [...vagas]
    .filter(v => (escolhasPorTutor.get(v.tutorId)?.length || 0) > 0 || v.ativo)
    .sort((a, b) => a.tutorName.localeCompare(b.tutorName, 'pt-BR'));

  // Inclui tutores que tenham escolhas mas não estejam na lista de vagas
  escolhasPorTutor.forEach((list, tutorId) => {
    if (!orderedTutors.some(v => v.tutorId === tutorId) && list[0]) {
      orderedTutors.push({
        id: `ext_${tutorId}`,
        schoolId: school?.id || '',
        anoLetivo,
        tutorId,
        tutorName: list[0].tutorName,
        limiteVagas: list.length,
        ativo: true,
      });
    }
  });

  orderedTutors.forEach(tutor => {
    const list = (escolhasPorTutor.get(tutor.tutorId) || []).sort((a, b) => {
      const cCmp = (a.className || '').localeCompare(b.className || '', 'pt-BR');
      if (cCmp !== 0) return cCmp;
      return a.studentName.localeCompare(b.studentName, 'pt-BR');
    });

    ensureSpace(14 + Math.min(list.length, 4) * 4.5);

    doc.setFillColor(238, 242, 255);
    doc.setDrawColor(199, 210, 254);
    doc.roundedRect(margin, y, maxWidth, 7.2, 1.2, 1.2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.4);
    doc.setTextColor(49, 46, 129);
    const areaTag = tutor.area ? ` (${tutor.area})` : '';
    doc.text(`${tutor.tutorName}${areaTag}`, margin + 3, y + 4.9);
    doc.text(`${list.length} / ${tutor.limiteVagas} vagas`, pageWidth - margin - 3, y + 4.9, {
      align: 'right',
    });
    y += 9;

    if (list.length === 0) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.8);
      doc.setTextColor(100, 116, 139);
      doc.text('Nenhum estudante vinculado neste ciclo.', margin + 3, y + 2);
      y += 6;
    } else {
      list.forEach((esc, idx) => {
        ensureSpace(5.5);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(8);
        doc.setTextColor(30, 41, 59);
        const statusLabel = esc.status === 'ajustado' ? ' [Ajustado]' : '';
        doc.text(`${idx + 1}. ${esc.studentName}${statusLabel}`, margin + 3, y + 2.5);
        doc.setTextColor(71, 85, 105);
        doc.text(esc.className || '—', pageWidth - margin - 3, y + 2.5, { align: 'right' });
        y += 4.6;
      });
      y += 2.5;
    }
  });

  // SEÇÃO 2: RELAÇÃO POR TURMA
  ensureSpace(18);
  y += 4;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('2. RELAÇÃO DE VÍNCULOS POR TURMA', margin, y);
  y += 5;

  const byClass = new Map<string, import('../types').TutoriaEscolha[]>();
  escolhas.forEach(e => {
    const key = e.className || 'Sem Turma';
    const arr = byClass.get(key) || [];
    arr.push(e);
    byClass.set(key, arr);
  });

  Array.from(byClass.entries())
    .sort((a, b) => a[0].localeCompare(b[0], 'pt-BR'))
    .forEach(([className, list]) => {
      const sortedList = [...list].sort((a, b) =>
        a.studentName.localeCompare(b.studentName, 'pt-BR')
      );
      ensureSpace(14 + Math.min(sortedList.length, 4) * 4.5);

      doc.setFillColor(241, 245, 249);
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(margin, y, maxWidth, 6.8, 1.2, 1.2, 'FD');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.3);
      doc.setTextColor(15, 23, 42);
      doc.text(`${className}`, margin + 3, y + 4.6);
      doc.text(`${sortedList.length} estudante(s)`, pageWidth - margin - 3, y + 4.6, {
        align: 'right',
      });
      y += 8.6;

      sortedList.forEach((esc, idx) => {
        ensureSpace(5.2);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.9);
        doc.setTextColor(30, 41, 59);
        doc.text(`${idx + 1}. ${esc.studentName}`, margin + 3, y + 2.4);
        doc.setTextColor(79, 70, 229);
        doc.text(esc.tutorName, pageWidth - margin - 3, y + 2.4, { align: 'right' });
        y += 4.5;
      });
      y += 2.5;
    });

  // Assinaturas
  ensureSpace(32);
  y += 8;
  const colW = (maxWidth - 16) / 2;
  doc.setDrawColor(100, 116, 139);
  doc.setLineWidth(0.3);
  doc.line(margin, y + 10, margin + colW, y + 10);
  doc.line(margin + colW + 16, y + 10, pageWidth - margin, y + 10);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(30, 41, 59);
  doc.text(ciclo.finalizadoPor || currentUser?.name || 'Vice-Direção / PAAC', margin + colW / 2, y + 14.5, {
    align: 'center',
  });
  doc.text(school?.directorName || 'Direção Escolar', margin + colW + 16 + colW / 2, y + 14.5, {
    align: 'center',
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.4);
  doc.setTextColor(100, 116, 139);
  doc.text('Responsável pela Auditoria e Validação', margin + colW / 2, y + 18.5, { align: 'center' });
  doc.text('Direção da Unidade Escolar', margin + colW + 16 + colW / 2, y + 18.5, { align: 'center' });

  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Ata Oficial — Dia da Escolha de Tutores PEI (${anoLetivo}) • Página ${p} de ${totalPages}`,
      pageWidth / 2,
      pageHeight - 8,
      { align: 'center' }
    );
  }

  doc.save(`ata_dia_da_escolha_tutores_${anoLetivo}.pdf`);
}
