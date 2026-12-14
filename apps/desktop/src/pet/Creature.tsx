import { useId } from 'react';
import { CelFur, Friend } from './Friends.js';
import './creature.css';
import './poses.css';

export type Mood = 'idle' | 'happy' | 'sleepy' | 'worried';

/** The preview and the native pose exporter share this original artwork. */
export function Creature({ mood, still = false, pet = '', pose = 'idle' }: { mood: Mood; still?: boolean; pet?: string; pose?: string }) {
  if (pet.startsWith('@')) return <Friend pet={pet} mood={mood} still={still} pose={pose}/>;
  return <Cat mood={mood} still={still} pose={pose}/>;
}

function Cat({ mood, still, pose }: { mood: Mood; still: boolean; pose: string }) {
  const id = useId();
  const eye = (cx: number) => mood === 'happy' || mood === 'sleepy'
    ? <path d={'M' + (cx - 6) + ' 82q6 ' + (mood === 'happy' ? -9 : 5) + ' 12 0'} fill="none" strokeWidth="3.3" />
    : <g className="cat-eye" stroke="none">
      <ellipse cx={cx} cy="81" rx="5.6" ry="7.4" fill="#302452" />
      <circle cx={cx + 1.5} cy="78.3" r="2.2" fill="white" />
      <circle cx={cx - 1.6} cy="84" r="1.35" fill="#b3a0fc" />
    </g>;
  return <svg className={'creature pose-' + pose + ' mood-' + mood + (still ? ' still' : '')} viewBox="0 0 160 150" aria-hidden="true">
    <defs>
      <CelFur id={id + '-fur'} light="#c1b5ff" mid="#9277ef" deep="#6c53c2"/>
      <linearGradient id={id + '-face'} x2="0" y2="1">
        <stop stopColor="#fff"/><stop offset=".78" stopColor="#fff8f3"/><stop offset="1" stopColor="#ffebe4"/>
      </linearGradient>
    </defs>
    <ellipse cx="79" cy="141" rx="51" ry="5.5" fill="#31245d" opacity=".19"/>
    <g stroke="#423264" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" fill={'url(#' + id + '-fur)'}>
      <g className="cat-tail">
        <path d="M102 117q23 0 27-20c2-14 17-15 19-2q4 36-40 40Z"/>
        <path d="M131 97c1-10 12-11 15-2q1 5-1 11l-16-4Z" stroke="none" fill="#ffecdb"/>
      </g>
      <g className="cat-body">
        <path d="M52 96q-21 15-13 34c8 16 74 16 82 0q8-19-13-34"/>
        <ellipse cx="80" cy="119" rx="24" ry="20" fill="#ffece5" stroke="none"/>
        <path d="M44 116q-10 10-3 20q11 9 22 1q6-9-9-13m62-8q10 10 3 20q-11 9-22 1q-6-9 9-13" fill="#fff7f0"/>
        <path d="M46 135v3m7-3v4m54-4v4m7-4v3" fill="none" strokeWidth="1.8"/>
        <path d="M49 100q28 22 62 0l-1 11q-29 18-60 0Z" fill="#fc819e"/>
        <circle cx="80" cy="118" r="8.4" fill="#ffcc59" strokeWidth="2.4"/>
        <path d="M78 115h4m-2 5v5" fill="none" strokeWidth="2"/>
        <g className="cat-head">
          <path d="M27 62C23 39 25 14 33 12q8-2 32 22q15-4 30 0q24-24 32-22c8 2 10 27 6 50q10 16 1 33c-9 16-39 17-54 17s-45-1-54-17q-9-17 1-33Z"/>
          <path d="M35 50q-2-14 0-25l19 15Zm90 0q2-14 0-25l-19 15Z" fill="#ffabbf" strokeWidth="2"/>
          <path d="M33 82c1-19 17-29 31-27q16 4 32 0c14-2 30 8 31 27q0 25-47 25T33 82Z" fill={'url(#' + id + '-face)'} stroke="none"/>
          <path d="M57 46q10-5 20-5" fill="none" stroke="#ddd5ff" strokeWidth="4"/>
          <path d="m115 42 3 8 8 3-8 3-3 8-3-8-8-3 8-3Z" fill="#ffdb77" strokeWidth="2"/>
          <g fill="#ff9aaf" stroke="none" opacity=".7"><ellipse cx="48" cy="91" rx="8" ry="4"/><ellipse cx="112" cy="91" rx="8" ry="4"/></g>
          {eye(60)}{eye(100)}
          {mood === 'worried' ? <path d="M74 95q6-7 12 0M53 67l10-4m44 4-10-4" fill="none"/>
            : <path d="M72 91q3 6 8 0 5 6 8 0" fill="none" strokeWidth="2.5"/>}
          <path d="M77 87h6l-3 3Z" strokeWidth="1.8" fill="#423264"/>
          <path d="m34 86-13-3m14 8-11 3m102-8 13-3m-14 8 11 3" strokeWidth="2"/>
        </g>
      </g>
    </g>
    {mood === 'sleepy' && <text x="129" y="33" fill="#9279f8" stroke="white" strokeWidth="2" paintOrder="stroke" fontWeight="bold" fontSize="16">z<tspan dy="-10">Z</tspan></text>}
    {mood === 'worried' && <path d="M140 43q-14 18 0 18t0-18" stroke="#423264" strokeWidth="2" fill="#73dafa"/>}
  </svg>;
}
