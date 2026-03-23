import type { MeetingAnalysis } from './analyzer.js';

/**
 * Format MeetingAnalysis into a single comprehensive meeting report:
 * - Header, participants, summary, discussions, decisions
 * - Action items grouped by priority with checkboxes
 * - Summary table at bottom
 */
export function formatMeetingReport(analysis: MeetingAnalysis): string {
  const lines: string[] = [];

  // ── Header ────────────────────────────────────────────────────────────────
  lines.push(`# 📋 ${analysis.title} — Báo Cáo Cuộc Họp`);
  lines.push(``);
  const meta: string[] = [`📅 **Ngày:** ${analysis.date}`];
  if (analysis.duration) meta.push(`⏱️ **Thời lượng:** ${analysis.duration}`);
  if (analysis.nextMeeting) meta.push(`🔜 **Họp tiếp theo:** ${analysis.nextMeeting}`);
  lines.push(`> ${meta.join(' &nbsp;|&nbsp; ')}`);
  lines.push(``);

  // ── Participants ───────────────────────────────────────────────────────────
  lines.push(`## 👥 Người Tham Gia`);
  lines.push(``);
  if (analysis.participants?.length > 0) {
    analysis.participants.forEach(p => lines.push(`- ${p}`));
  } else {
    lines.push(`- *Chưa xác định*`);
  }
  lines.push(``);

  // ── Summary ───────────────────────────────────────────────────────────────
  lines.push(`## 📋 Tóm Tắt`);
  lines.push(``);
  lines.push(analysis.summary || '*Không có tóm tắt*');
  lines.push(``);

  // ── Agenda ────────────────────────────────────────────────────────────────
  if (analysis.agenda?.length > 0) {
    lines.push(`## 📌 Agenda`);
    lines.push(``);
    analysis.agenda.forEach((item, i) => lines.push(`${i + 1}. ${item}`));
    lines.push(``);
  }

  // ── Key Discussions ───────────────────────────────────────────────────────
  if (analysis.keyDiscussions?.length > 0) {
    lines.push(`## 💬 Nội Dung Thảo Luận`);
    lines.push(``);
    analysis.keyDiscussions.forEach(d => {
      lines.push(`### ${d.topic}`);
      lines.push(``);
      if (d.points?.length > 0) d.points.forEach(p => lines.push(`- ${p}`));
      lines.push(``);
    });
  }

  // ── Decisions ─────────────────────────────────────────────────────────────
  lines.push(`## ✅ Quyết Định`);
  lines.push(``);
  if (analysis.decisions?.length > 0) {
    analysis.decisions.forEach((d, i) => lines.push(`${i + 1}. ${d}`));
  } else {
    lines.push(`*Không có quyết định nào được ghi nhận*`);
  }
  lines.push(``);

  // ── Action Items ──────────────────────────────────────────────────────────
  lines.push(`## 🎯 Action Items`);
  lines.push(``);

  if (!analysis.actionItems || analysis.actionItems.length === 0) {
    lines.push(`*Không có action items*`);
    lines.push(``);
  } else {
    const high = analysis.actionItems.filter(i => i.priority === 'Cao');
    const med  = analysis.actionItems.filter(i => i.priority === 'Trung bình');
    const low  = analysis.actionItems.filter(i => i.priority === 'Thấp');

    const renderGroup = (
      items: typeof analysis.actionItems,
      emoji: string,
      label: string,
    ) => {
      if (items.length === 0) return;
      lines.push(`### ${emoji} ${label} (${items.length})`);
      lines.push(``);
      items.forEach(item => {
        const dl = item.deadline !== 'Chưa xác định' ? ` — 📅 ${item.deadline}` : '';
        const owner = item.owner !== 'Chưa xác định' ? ` — 👤 ${item.owner}` : '';
        lines.push(`- [ ] **${item.task}**${owner}${dl}`);
        if (item.notes) lines.push(`  - 📝 ${item.notes}`);
      });
      lines.push(``);
    };

    renderGroup(high, '🔴', 'Ưu tiên Cao');
    renderGroup(med,  '🟡', 'Ưu tiên Trung Bình');
    renderGroup(low,  '🟢', 'Ưu tiên Thấp');

    // Summary table
    lines.push(`---`);
    lines.push(``);
    lines.push(`### 📊 Bảng tổng hợp`);
    lines.push(``);
    lines.push(`| # | Công việc | Người phụ trách | Deadline | Ưu tiên | Trạng thái |`);
    lines.push(`|---|-----------|-----------------|----------|---------|------------|`);
    analysis.actionItems.forEach((item, i) => {
      const p = item.priority === 'Cao' ? '🔴 Cao' : item.priority === 'Trung bình' ? '🟡 TB' : '🟢 Thấp';
      lines.push(`| ${i + 1} | ${item.task} | ${item.owner} | ${item.deadline} | ${p} | ⬜ |`);
    });
    lines.push(``);
  }

  // ── Footer ─────────────────────────────────────────────────────────────────
  lines.push(`---`);
  lines.push(`*Báo cáo được tạo tự động bởi Meeting Analyzer — ${new Date().toLocaleString('vi-VN')}*`);

  return lines.join('\n');
}
