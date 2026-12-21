#!/usr/bin/env node
/**
 * Daily Lesson Manager for English-Speaking-study-app
 * Usage:
 *   node scripts/new-lesson.mjs --reindex
 *   node scripts/new-lesson.mjs --validate
 *   node scripts/new-lesson.mjs --week 1 --day 2 --topic "집에서 요리하기 & 주말 루틴" --grammar "현재완료 (have p.p.) - 경험 심화"
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const LESSONS_DIR = path.join(ROOT, 'data', 'lessons');
const INDEX_PATH = path.join(LESSONS_DIR, 'index.json');
const CURRICULUM_PATH = path.join(ROOT, 'data', 'curriculum.json');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    }
  }
  return args;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function todayISO() {
  const d = new Date();
  const offset = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - offset).toISOString().slice(0, 10);
}

function validateLesson(lesson, filename) {
  const errors = [];
  const required = ['id', 'week', 'day', 'topic', 'grammarTitle', 'expressions', 'grammar', 'drills', 'freeTalk'];
  for (const field of required) {
    if (lesson[field] === undefined || lesson[field] === null) {
      errors.push(`${filename}: missing required field "${field}"`);
    }
  }
  if (!Array.isArray(lesson.expressions) || lesson.expressions.length < 1) {
    errors.push(`${filename}: expressions must be a non-empty array`);
  }
  if (!Array.isArray(lesson.drills) || lesson.drills.length < 1) {
    errors.push(`${filename}: drills must be a non-empty array`);
  }
  if (lesson.freeTalk && !lesson.freeTalk.starterQuestion) {
    errors.push(`${filename}: freeTalk.starterQuestion is required`);
  }
  return errors;
}

function reindex() {
  const files = fs
    .readdirSync(LESSONS_DIR)
    .filter((f) => f.endsWith('.json') && f !== 'index.json')
    .sort();

  const entries = [];
  const allErrors = [];

  for (const file of files) {
    const fullPath = path.join(LESSONS_DIR, file);
    const data = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    allErrors.push(...validateLesson(data, file));
    entries.push({
      id: data.id,
      week: data.week,
      day: data.day,
      date: data.date || todayISO(),
      title: data.grammarTitle,
      topic: data.topic,
      correctionStyle: data.correctionStyle || (data.week <= 4 ? 'balanced' : 'progressive'),
      expressionCount: Array.isArray(data.expressions) ? data.expressions.length : 0,
      drillCount: Array.isArray(data.drills) ? data.drills.length : 0,
      file: `data/lessons/${file}`
    });
  }

  entries.sort((a, b) => a.week - b.week || a.day - b.day);

  const indexObj = {
    updatedAt: todayISO(),
    lessons: entries
  };
  fs.writeFileSync(INDEX_PATH, JSON.stringify(indexObj, null, 2) + '\n', 'utf8');
  console.log(`Updated ${path.relative(ROOT, INDEX_PATH)} with ${entries.length} lesson(s).`);

  if (allErrors.length > 0) {
    console.error('Validation errors:');
    for (const err of allErrors) console.error(' -', err);
    process.exitCode = 1;
  } else {
    console.log('All lesson files validated successfully.');
  }
}

function scaffoldLesson(args) {
  const week = Number(args.week);
  const day = Number(args.day);
  if (!Number.isInteger(week) || week < 1 || week > 12) {
    throw new Error('--week must be an integer between 1 and 12');
  }
  if (!Number.isInteger(day) || day < 1 || day > 7) {
    throw new Error('--day must be an integer between 1 and 7');
  }

  const curriculum = JSON.parse(fs.readFileSync(CURRICULUM_PATH, 'utf8'));
  const weekInfo = curriculum.weeks.find((w) => w.week === week);
  const id = `w${pad2(week)}-d${pad2(day)}`;
  const targetPath = path.join(LESSONS_DIR, `${id}.json`);

  if (fs.existsSync(targetPath) && !args.force) {
    throw new Error(`${targetPath} already exists. Pass --force to overwrite.`);
  }

  const template = {
    id,
    week,
    day,
    date: args.date || todayISO(),
    phase: weekInfo ? weekInfo.phase : Math.ceil(week / 4),
    correctionStyle: weekInfo ? weekInfo.correctionStyle : week <= 4 ? 'balanced' : 'progressive',
    topic: args.topic || '일상 주제 입력',
    grammarTitle: args.grammar || (weekInfo ? weekInfo.grammar : `${week}주차 핵심 문법`),
    summary: `${week}주차 ${day}일차 학습 요약`,
    expressions: [1, 2, 3, 4, 5].map((n) => ({
      id: n,
      badge: n === 5 ? '필러 (시간 벌기)' : `표현 ${n}`,
      isFiller: n === 5,
      expression: `expression ${n}`,
      speakExpr: `expression ${n}`,
      meaning: '한국어 뜻 입력',
      example: 'English example sentence.',
      exampleKo: '한국어 예문 해석',
      keywords: [`expression ${n}`]
    })),
    grammar: {
      comparisons: [
        { tag: '초보 표현', highlight: false, phrase: 'Basic example', speakText: 'Basic example', explanation: '비교 설명 입력' },
        { tag: '오늘의 문법', highlight: true, phrase: 'Target example', speakText: 'Target example', explanation: '핵심 뉘앙스 설명 입력' }
      ],
      formulas: [
        { type: '질문', color: 'sky', formula: 'Formula 1', meaning: '해석 1', example: 'Example 1.' },
        { type: '긍정', color: 'emerald', formula: 'Formula 2', meaning: '해석 2', example: 'Example 2.' },
        { type: '부정', color: 'rose', formula: 'Formula 3', meaning: '해석 3', example: 'Example 3.' }
      ],
      proTip: 'IH 탈출 실전 팁 입력'
    },
    drills: Array.from({ length: 10 }, (_, idx) => ({
      id: idx + 1,
      prompt: `영작 문제 ${idx + 1}`,
      hint: '핵심 단어/패턴 힌트',
      modelAnswer: `Model answer ${idx + 1}.`,
      altAnswer: ''
    })),
    freeTalk: {
      scenario: '실전 꼬리물기 프리토킹 상황 설명',
      goal: '오늘 배운 문법과 표현 5개를 대화 속에서 자연스럽게 사용해 보세요.',
      starterQuestion: 'Hi! Ready to chat about today’s topic?',
      followUpQuestions: [
        'Follow-up question 1?',
        'Follow-up question 2?',
        'Follow-up question 3?',
        'Follow-up question 4?',
        'Follow-up question 5?'
      ]
    }
  };

  fs.writeFileSync(targetPath, JSON.stringify(template, null, 2) + '\n', 'utf8');
  console.log(`Created ${path.relative(ROOT, targetPath)}`);
  reindex();
}

const args = parseArgs(process.argv.slice(2));
if (args.reindex || args.validate) {
  reindex();
} else if (args.week && args.day) {
  scaffoldLesson(args);
} else {
  console.log('Usage:');
  console.log('  node scripts/new-lesson.mjs --reindex');
  console.log('  node scripts/new-lesson.mjs --validate');
  console.log('  node scripts/new-lesson.mjs --week 1 --day 2 --topic "..." --grammar "..."');
}
