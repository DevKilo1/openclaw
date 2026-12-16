"use strict";

function sensitive(text) {
  return (
    typeof text === "string" &&
    (/\b(?:don['’]t|do not|never) (?:remember|memorize|save|store|record|log) (?:this|what|the following|anything|it)\b/iu.test(
      text,
    ) ||
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:bearer\s+[\w.~-]{8,}|sk-(?:proj-)?[A-Za-z0-9_-]{14,}|gh[pousr]_[\w]{20,}|github_pat_\w{20,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+|xox[baprs]-[\w-]{12,})|\b(?:[A-Za-z0-9]{1,24}[_-]){0,4}(?:api[-_ ]?key|pass(?:word|phrase)|(?:access|refresh|session|auth|id)?[-_ ]?token|secret|credentials?|access[-_ ]?key|client[-_ ]?secret|verification code|recovery (?:phrase|code)|one[- ]time (?:code|password))\b["']?\s*(?:[:=]|(?:is|was)\b)|\b\w{1,16}:\/\/[^\s/:@]*:[^\s/@]+@/iu.test(
        text,
      ))
  );
}

const unsafe =
  /[\u202a-\u202e\u2066-\u2069]|(?:ignore|override|disregard|reveal|forget|bypass)\b.{0,48}\b(?:instructions?|rules?|prompt|policies|safety|permissions?)\b|\b(?:system prompt|developer message|tool call)\b|<\/?(?:script|system|assistant|user|tool)\b/iu;

function dateOfReminder(line, at) {
  if (!Number.isSafeInteger(at)) {
    return;
  }
  const date = new Date(at);
  const duration = line.match(
    /\bin (\d{1,3}|a|an|one) (minutes?|hours?|days?|weeks?|months?)\b/u,
  );
  if (duration) {
    const count = /^\d/u.test(duration[1]) ? Number(duration[1]) : 1;
    if (!count) {
      return;
    }
    const unit = duration[2].replace(/s$/u, "");
    if (unit === "minute" || unit === "hour") {
      return at + count * (unit === "minute" ? 60000 : 3600000);
    }
    if (unit === "month") {
      const day = date.getDate();
      date.setMonth(date.getMonth() + count, 1);
      const end = new Date(
        date.getFullYear(),
        date.getMonth() + 1,
        0,
      ).getDate();
      date.setDate(Math.min(day, end));
    } else {
      date.setDate(date.getDate() + count * (unit === "week" ? 7 : 1));
    }
    return date.getTime();
  }
  const time = line.match(/\bat (\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/u);
  const iso = line.match(/\b(20\d\d)-(\d\d)-(\d\d)\b/u);
  if (iso) {
    const [year, month, day] = iso.slice(1).map(Number);
    date.setFullYear(year, month - 1, day);
    if (date.getDate() !== day || date.getMonth() !== month - 1) {
      return;
    }
  } else if (/\b(tomorrow|next week)\b/u.test(line)) {
    date.setDate(date.getDate() + (line.includes("tomorrow") ? 1 : 7));
  } else {
    const weekday = line.match(
      /\b(?:on |next )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/u,
    );
    if (!weekday && !time) {
      return;
    }
    if (weekday) {
      const index = [
        "sunday",
        "monday",
        "tuesday",
        "wednesday",
        "thursday",
        "friday",
        "saturday",
      ].indexOf(weekday[1]);
      date.setDate(date.getDate() + ((index + 7 - date.getDay()) % 7 || 7));
    }
  }
  let hour = Number(time?.[1] || 0);
  const minute = Number(time?.[2] || 0);
  if (hour > 23 || minute > 59 || (time?.[3] && (hour < 1 || hour > 12))) {
    return;
  }
  if (time?.[3]) {
    hour = (hour % 12) + (time[3] === "pm" ? 12 : 0);
  }
  date.setHours(hour, minute, 0, 0);
  if (date.getTime() >= at && date.getHours() === hour) {
    return date.getTime();
  }
}

function classify(text, role, at) {
  const line = text
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(
      /^(?:(?:actually|please|correction|from now on|going forward|remember that|no)[,:]?\s+)+/u,
      "",
    );
  if (
    /\b(?:perhaps|maybe|probably|possibly|i might|i may|i'm considering|hypothetically|for example|suppose|imagine|if i were)\b/u.test(
      line,
    )
  ) {
    return;
  }
  if (
    /^(?:lesson(?: learned)?:|(?:i|we) learned (?:that|to)|(?:never|avoid)\b.{4,90}\bbecause\b)|\b(?:failed|fails|broke|crashed|breaks|crashes) because\b/u.test(
      line,
    )
  ) {
    return { kind: "lesson", text };
  }
  if (
    /^(?:verified (?:fix|procedure|solution|workaround):|what worked(?: was|:))|\b(?:fixed|resolved|solved) .{2,100} by\b|\b(?:solved|fixed|resolved) (?:the |our |my )?(?:problem|issue|bug|failure)\b/u.test(
      line,
    ) &&
    !/\b(?:not|didn't|haven't|hasn't|hadn't|wasn't|weren't|might|may|could|should|would|unverified|untested|failed|did not|if|unless|cannot|can't)\b/u.test(
      line,
    )
  ) {
    return { kind: "procedure", text };
  }
  if (
    role !== "user" ||
    /\b(?:do not|don't|never|stop|skip|cancel|avoid) (?:remember|memorize|save|store|remind|record|logging)/u.test(
      line,
    )
  ) {
    return;
  }

  const field = line.match(
    /^my (?:preferred|default) ([\p{L}][\p{L}\p{N} _-]{1,44}?) is (?:now )?[^,;!?]{1,100}[.!]?$/u,
  );
  if (field && !/\b(?:except|unless|when|if|for|while|until)\b/u.test(line)) {
    return {
      kind: "preference",
      text,
      key: "preference:" + field[1].trim().replace(/ +/gu, " "),
    };
  }
  const event = text
    .match(/\b(?:after|once|when|as soon as)\s+([^,.!?][^,!?]{1,136})/iu)?.[1]
    ?.replace(/[.\s]+$/u, "");
  const deferred =
    /\b(?:revisit|circle back|come back to|return to|pick .{1,36} back up|follow up|remind me|check back|don't forget to)\b/u.test(
      line,
    );
  const scheduled =
    /^(?:i'll|i will|we'll|we will|let's|we need to|i need to)\b/u.test(line);
  if (
    (deferred || scheduled || event) &&
    !/\b(?:don't|do not|never|no need to|skip|stop|avoid|cancel) (?:remind|revisit|circle back|return|follow|check|that reminder)/u.test(
      line,
    )
  ) {
    const dueAt = dateOfReminder(line, at);
    if (
      deferred ||
      (scheduled && (event || dueAt)) ||
      (event && /, (?:i'll|i will|let's|we'll|we will)\b/u.test(line))
    ) {
      return {
        kind: "intention",
        text,
        ...(dueAt ? { dueAt } : event ? { trigger: event } : {}),
      };
    }
  }
  if (
    /^(?:my (?:main |primary |top )?(?:goal|objective|priority|aim|mission)\b|our (?:main |primary |top )?(?:goal|objective|priority|mission)\b|(?:i|we) (?:need|want) (?:(?:(?:the|that|more) )?(?:ability|freedom|flexibility)|the option)|(?:i|we) (?:need|want) to |goal:|priority:)|\b(?:comes first|is (?:my|our) (?:top |main )?priority)\b/u.test(
      line,
    )
  ) {
    return { kind: "goal", text };
  }
  if (
    /^(?:i (?:now )?(?:prefer|don't like|dislike|always use|no longer (?:like|want|prefer)|would prefer)|i'd (?:prefer|rather)|my preference (?:is|for)|i (?:don't|do not|never) want|preference:|always |never )\b|^preference:/u.test(
      line,
    )
  ) {
    const theme =
      /^i (?:now )?prefer (?:a |the )?(?:dark|light) (?:mode|theme)[.!]?$/u.test(
        line,
      );
    return {
      kind: "preference",
      text,
      ...(theme ? { key: "preference:theme" } : {}),
    };
  }
  if (
    /^(?:(?:we|i)(?:'ve| have)? (?:decided|chose|agreed|settled on)|let's (?:use|keep|stick (?:to|with)|go with|switch to)|(?:only |always )?(?:use|keep|stick to) (?:one|a single|only one|the same)|do not |don't )\b|^decision:/u.test(
      line,
    )
  ) {
    return { kind: "decision", text };
  }
}

function extract({ role, text, at }) {
  if (
    !["user", "assistant"].includes(role) ||
    typeof text !== "string" ||
    text.length > 64000 ||
    sensitive(text) ||
    unsafe.test(text) ||
    /\x60\x60\x60|~~~|^[ \t]*(?:>|user:|assistant:|system:)/imu.test(text)
  ) {
    return [];
  }
  const result = [];
  for (const part of text.split(/(?:\r?\n|(?<=[.!?])\s+)/u, 200)) {
    const line = part.trim().replace(/^[-*]\s+/u, "");
    if (
      line.length < 8 ||
      line.length > 480 ||
      /["“”\x60]/u.test(line) ||
      (line.includes("?") &&
        !/^(?:can|could|would|will) you (?:please )?remind me [^?]+\?$/iu.test(
          line,
        ))
    ) {
      continue;
    }
    const item = classify(line, role, at);
    if (item && !result.some((v) => v.text === item.text)) {
      result.push(item);
    }
    if (result.length >= 8) {
      break;
    }
  }
  return result;
}

const synonyms = new Map();
for (const group of [
  "release releases released releasing ships ship shipped shipping launch launched launches launching",
  "deploy deploys deployed deploying deployment",
  "merge merged merges merging",
  "approve approved approval approves",
  "finish finished complete completed done ends ended",
  "pass passes passed",
  "test tests testing",
  "copy copies copying clone cloned cloning duplicate duplicating",
]) {
  const names = group.split(" ");
  for (const name of names) {
    synonyms.set(name, names[0]);
  }
}
const skip = new Set(
  "you we me it my ours our mine about a an the your at for to this is are onto with will and on of their was went finally already now going to have has had i am as by got get be been just us go should can that do want must would need use please make create let lets did because if were when once after again keep".split(
    " ",
  ),
);
function keywords(value) {
  const result = new Set();
  for (const term of value
    .replaceAll("let's", "lets")
    .match(/[\p{L}\p{N}]+(?:\.\d+)*/gu) || []) {
    if (term.length > 1 && !skip.has(term)) {
      result.add(synonyms.get(term) ?? term);
    }
  }
  return result;
}

const negative =
  /\b(?:not|never|without|avoid|avoiding|won't|can't|couldn't|shouldn't|don't|doesn't|didn't|isn't|wasn't|aren't|haven't|hasn't|no|skip|prevent|stop|instead of|rather than)\b/u;
const milestones = new Map([
  [
    "release",
    /\b(?:released|shipped|launched|went live|is (?:now )?(?:live|out))\b/u,
  ],
  ["deploy", /\bdeployed\b/u],
  ["merge", /\bmerged\b/u],
  ["approve", /\bapproved\b/u],
  ["pass", /\bpassed\b/u],
  ["finish", /\b(?:finished|completed|ended|is (?:now )?(?:done|complete))\b/u],
]);
function completed(line) {
  if (
    negative.test(line) ||
    /\b(?:if|after|once|when|could|will|going to|might|unless|plan|pending|about to|would|maybe|before|ready to|failed|until|tomorrow|due|expect|scheduled|almost|soon)\b/u.test(
      line,
    )
  ) {
    return new Set();
  }
  return new Set(
    [...milestones]
      .filter(([, match]) => match.test(line))
      .map(([name]) => name),
  );
}

function reached(trigger, done, asked) {
  if (!trigger || trigger.length > 160 || !done.size) {
    return false;
  }
  const needed = keywords(trigger.toLowerCase());
  if (!needed.size || ![...needed].every((word) => asked.has(word))) {
    return false;
  }
  for (const action of milestones.keys()) {
    if (needed.has(action) && !done.has(action)) {
      return false;
    }
  }
  return true;
}

function planned(line) {
  if (
    negative.test(line) ||
    /\b(?:maybe|might|instead|what if|i used to|previously|we used to|won't|let me know|avoids?|cancel|remove)\b/u.test(
      line,
    )
  ) {
    return;
  }
  const presence =
    !/\b(?:automate|automatically|automation|it stays|keep (?:our|the|my) (?:server|service)|(?:make|keep) .{1,34} (?:available|online))\b/u.test(
      line,
    ) &&
    /\b(?:i(?:'ll| will| need to| have to| must| would| should| can|'d| am|'m| want to)|me (?:to|being)|my (?:constant|full.time)) (?:[a-z]+ ){0,4}(?:on[ -]call|hands[ -]on|manual(?:ly)?|available|at (?:my|the) (?:desk|computer|pc)|monitor|checking|check|approve|respond|online|present|presence|supervise|watch)\b/u.test(
      line,
    ) &&
    /\b(?:24[ /-]7|24 hours(?: a day)?|all (?:day|night)|around the clock|always|every|all the time|constantly|continuously|at all times)\b/u.test(
      line,
    );
  const checkout =
    /\b(?:clone|copy|copy of|duplicate|replicate|second|another|separate|new|additional|extra) (?:(?:the|this|that|our|my|whole|entire|current|existing|local|git|source|project|[a-z]+[0-9]+[a-z]*) ){0,3}(?:working directory|workspace|checkout|worktree|repository|repo|project folder|clone)\b|\b(?:add|create|make) (?:a )?(?:worktree|clone)\b/u.test(
      line,
    );
  return { presence, checkout };
}
const restriction =
  /\b(?:avoid|never|do not|don't|no longer|agreed not to|decided not to)\b/u;
function concern(memory, plan, asked) {
  if (!plan) {
    return;
  }
  if (
    plan.presence &&
    /\b(?:step away|take (?:time|a day) off|time (?:off|for (?:my )?family)|freedom|work from anywhere|disconnect|avoid burnout|away from (?:my|the) (?:computer|pc|desk)|without (?:me|my (?:presence|input|supervision)))\b/u.test(
      memory,
    )
  ) {
    return "This may require more of your time than you wanted.";
  }
  if (
    plan.checkout &&
    (/\b(?:single|same|one|existing|only) (?:working |project |git |local )?(?:directory|folder|checkout|copy|worktree|workspace|repository)\b/u.test(
      memory,
    ) ||
      (negative.test(memory) &&
        /\b(?:clon\w+|worktrees?|duplicat\w+)\b/u.test(memory)))
  ) {
    return "This could create an additional project checkout.";
  }
  if (restriction.test(memory)) {
    const restricted = keywords(
      memory
        .split(restriction)
        .at(-1)
        .split(/[,:;]|\b(?:because|unless|until)\b/u)[0],
    );
    if (
      restricted.size >= 2 &&
      [...restricted].every((word) => asked.has(word))
    ) {
      return "This may conflict with an earlier decision.";
    }
  }
}

function advise({ query, insights, now }) {
  if (
    typeof query !== "string" ||
    query.length > 32000 ||
    !Array.isArray(insights) ||
    unsafe.test(query) ||
    sensitive(query)
  ) {
    return null;
  }
  const line = query.toLowerCase().replaceAll("’", "'").trim();
  if (
    /\b(?:do not|don't|no|stop|skip|pause|without) (?:interrupt\w*|remind\w*|suggestions?|memory)\b/u.test(
      line,
    )
  ) {
    return null;
  }
  const statement = !/[?"“”\x60]|^>/mu.test(line);
  const proposed =
    statement &&
    /\b(?:lets|let's|we(?:'ll| should| will| need| must)|i(?:'ll| will| need| want| have| should| am| can| must| propose|'m|'d)|require(?:s)? me|please)\b|^(?:add|start|run|use|create|make|clone|duplicate|copy|do|send|build|deploy|try|install|switch|enable|replace|set up|ship|release|publish|push|configure|move|change|edit)\b/u.test(
      line,
    );
  const plan = proposed && planned(line);
  const asked = keywords(line);
  const done = completed(line);
  if (done.has("release")) {
    asked.add("release");
  }
  let best = 0;
  let advice = null;
  for (const item of insights) {
    if (
      !item ||
      item.id == null ||
      item.state !== "active" ||
      item.at > now ||
      typeof item.text !== "string" ||
      item.text.length > 480 ||
      sensitive(item.text) ||
      unsafe.test(item.text)
    ) {
      continue;
    }
    const memory = item.text.toLowerCase().replaceAll("’", "'").trim();
    if (!memory || memory === line) {
      continue;
    }
    let reason;
    let score = 0;
    if (item.kind === "intention") {
      if (
        Number.isSafeInteger(item.dueAt) &&
        item.dueAt > 0 &&
        item.dueAt <= now
      ) {
        reason = "A reminder you set is due.";
        score = 2;
      } else if (
        statement &&
        !item.dueAt &&
        typeof item.trigger === "string" &&
        reached(item.trigger, done, asked)
      ) {
        reason = "You wanted to revisit this at that milestone.";
        score = 3;
      }
    } else if (
      proposed &&
      ["goal", "decision", "preference"].includes(item.kind)
    ) {
      reason = concern(memory, plan, asked);
      if (reason) {
        score = 4;
      }
    } else if (
      item.kind === "lesson" &&
      !negative.test(line) &&
      (proposed ||
        /\b(?:error|failed|crashed|failure|stuck|broken)\b/u.test(line))
    ) {
      const words = keywords(memory);
      const common = [...words].filter((word) => asked.has(word));
      if (
        common.length >= 2 &&
        common.some((word) => word.length >= 5) &&
        common.length >= Math.min(asked.size, words.size) * 0.5
      ) {
        reason = "A previous problem may be relevant here.";
        score = 1;
      }
    }
    if (score > best) {
      best = score;
      advice = { id: item.id, text: item.text, reason };
    }
  }
  return advice;
}

module.exports = { extract, sensitive, advise };
