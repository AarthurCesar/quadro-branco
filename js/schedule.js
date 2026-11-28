/**
 * Cronograma dos lembretes — usado pelo app (js/reminders.js) e pelo
 * servidor (api/reminders.js), para os dois decidirem igual.
 *
 * Sem nada de navegador ou de Node aqui: só contas com datas.
 *
 * Além do aviso na antecedência escolhida em ⚙️, os compromissos com horário
 * ganham lembretes progressivos no último dia, cada vez mais próximos:
 *
 *   24 h · 19 h · 14 h · 9 h   (de 5 em 5 horas)
 *   6 h · 3 h                  (de 3 em 3 horas)
 *   2 h · 1 h                  (de hora em hora)
 *   30 min · 10 min · na hora
 *
 * Os de dia inteiro: véspera às 20h, no dia às 8h e às 13h.
 *
 * Para não virar uma enxurrada de avisos:
 * - Só sai um aviso por vez: se vários passos venceram juntos (ex.: o
 *   agendador ficou parado), vale só o mais recente.
 * - Passo que já passou não é recuperado depois (só o da antecedência
 *   escolhida, que avisa mesmo atrasado, como antes).
 * - Passos de 2 h ou mais que cairiam entre 22h e 7h são pulados (ninguém
 *   precisa acordar de madrugada para algo que ainda está longe).
 * - Passos anteriores à criação do compromisso não contam: criar algo para
 *   daqui a 4 horas não gera um aviso na mesma hora; o próximo é o de 3 h.
 * - Passos colados na antecedência escolhida (menos de 10 min de diferença)
 *   são descartados, para não avisar duas vezes seguidas.
 * - Todos usam a mesma "tag" de notificação: o aviso novo substitui o
 *   anterior na central do celular, em vez de empilhar.
 */

export const MINUTE = 60 * 1000;
export const DAY = 24 * 60 * MINUTE;

/** Passos progressivos, em minutos antes do compromisso. */
export const PROGRESSIVE_STEPS = [1440, 1140, 840, 540, 360, 180, 120, 60, 30, 10, 0];

/** Por quanto tempo um passo ainda pode sair depois da hora (atraso do agendador). */
export const STEP_WINDOW_MS = 15 * MINUTE;

const QUIET_FROM = 22;
const QUIET_TO = 7;
const QUIET_MIN_STEP = 120;
const MIN_GAP_FROM_LEAD = 10;

/** Hora (0–23) do instante `ts` no fuso `tz` (ou no fuso do aparelho). */
export function hourInZone(ts, tz) {
  const text = new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, hour: '2-digit', hourCycle: 'h23' })
    .format(new Date(ts));
  return Number(text) % 24;
}

function isQuiet(ts, tz) {
  const hour = hourInZone(ts, tz);
  return hour >= QUIET_FROM || hour < QUIET_TO;
}

/** Passos de um compromisso com horário: [{ minutes, lead }] do mais distante ao mais próximo. */
export function stepsFor(lead, progressive) {
  const steps = new Map([[lead, { minutes: lead, lead: true }]]);
  if (progressive) {
    for (const minutes of PROGRESSIVE_STEPS) {
      if (steps.has(minutes) || Math.abs(minutes - lead) < MIN_GAP_FROM_LEAD) continue;
      steps.set(minutes, { minutes, lead: false });
    }
  }
  return [...steps.values()].sort((a, b) => b.minutes - a.minutes);
}

/**
 * Decide o lembrete de um compromisso agora.
 *
 * @param {object} p
 * @param {number} p.at          instante do compromisso (ms); dia inteiro = 08:00 do dia
 * @param {boolean} p.hasTime    o compromisso tem horário?
 * @param {number} p.lead        antecedência escolhida, em minutos
 * @param {boolean} p.progressive lembretes progressivos ligados?
 * @param {number} [p.createdAt] quando o compromisso foi criado (ms)
 * @param {number} p.now
 * @param {string} [p.tz]        fuso da pessoa (no app, o do aparelho)
 * @returns {{ send: { key: string, minutes: number } | null, next: number | null }}
 *   `send`: o passo a avisar agora (a chave serve para não repetir o envio);
 *   `next`: quando haverá o próximo passo (para o app agendar o timer).
 */
export function planReminder({ at, hasTime, lead, progressive, createdAt = 0, now, tz }) {
  const steps = (hasTime ? timedSteps(lead, progressive, tz, at) : allDaySteps(lead, progressive, at))
    .filter((step) => step.lead || step.due >= createdAt);

  // O passo "atual" é o mais recente cuja hora já chegou.
  let current = null;
  let next = null;
  for (const step of steps) {
    if (step.due <= now) {
      if (!current || step.due >= current.due) current = step;
    } else if (next === null || step.due < next) {
      next = step.due;
    }
  }

  let send = null;
  if (current) {
    // A antecedência escolhida avisa mesmo atrasada, até o compromisso começar
    // (ex.: criado em cima da hora); os progressivos só valem perto da hora deles.
    const inTime = current.lead ? now <= at + STEP_WINDOW_MS : now < current.due + STEP_WINDOW_MS;
    if (inTime) send = { key: current.key, minutes: current.minutes };
  }
  return { send, next };
}

function timedSteps(lead, progressive, tz, at) {
  return stepsFor(lead, progressive)
    .map((step) => ({ ...step, key: String(step.minutes), due: at - step.minutes * MINUTE }))
    .filter((step) => step.lead || !(step.minutes >= QUIET_MIN_STEP && isQuiet(step.due, tz)));
}

/**
 * Dia inteiro (`at` = 08:00 do dia): o aviso da antecedência (às 8h do dia,
 * ou às 8h da véspera com "1 dia antes") e, com os progressivos, véspera às
 * 20h, no dia às 8h e às 13h.
 */
export const ALL_DAY_STEPS = [720, 0, -300]; // minutos antes das 8h do dia

function allDaySteps(lead, progressive, at) {
  const leadMinutes = lead >= 1440 ? 1440 : 0;
  // A chave do aviso da antecedência é o número escolhido, como antes.
  const steps = [{ minutes: leadMinutes, lead: true, key: String(lead) }];
  if (progressive) {
    for (const minutes of ALL_DAY_STEPS) {
      if (minutes !== leadMinutes) steps.push({ minutes, lead: false, key: `d${minutes}` });
    }
  }
  return steps.map((step) => ({ ...step, due: at - step.minutes * MINUTE }));
}

/** "Começa em 2 min", "Começa em 1 h 20 min", "Começa agora" ou "Começou há 5 min". */
export function describeCountdown(msUntil) {
  const minutes = Math.round(msUntil / MINUTE);
  if (minutes < 0) return `Começou há ${-minutes} min`;
  if (minutes === 0) return 'Começa agora';
  if (minutes < 60) return `Começa em ${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `Começa em ${h} h ${m} min` : `Começa em ${h} h`;
}
