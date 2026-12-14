import { useId } from 'react';
import type { Mood } from './Creature.js';

// Original companion artwork. The native player and the library use the same poses.
const palettes: Record<string, string[]> = {
  '@fox': ['#ffca6b', '#ff9343', '#e96735', '#613735'],
  '@bunny': ['#fffefa', '#fff7f1', '#f4cdda', '#674257'],
  '@penguin': ['#7696cc', '#516ea2', '#354978', '#283354'],
  '@frog': ['#c3f478', '#83da8d', '#47bfa4', '#295857'],
  '@panda': ['#fffefa', '#fff8ed', '#e6dbd9', '#34334a'],
};

/** Broad highlight, a soft-edged cel shadow and a little reflected light. */
export function CelFur({ id, light, mid, deep }: { id: string; light: string; mid: string; deep: string }) {
  return <radialGradient id={id} cx=".42" cy=".27" r=".79">
    <stop stopColor={light}/><stop offset=".52" stopColor={mid}/>
    <stop offset=".75" stopColor={mid}/><stop offset=".80" stopColor={deep}/>
    <stop offset=".94" stopColor={deep}/><stop offset="1" stopColor={mid}/>
  </radialGradient>;
}

export function Friend({ pet, mood, still, pose }: { pet: string; mood: Mood; still: boolean; pose: string }) {
  const id = useId();
  const [light, mid, deep, ink] = palettes[pet] ?? palettes['@fox'];
  const fur = 'url(#' + id + ')';
  const cream = '#fff8ed';
  const bunny = pet === '@bunny', panda = pet === '@panda', fox = pet === '@fox';
  const frog = pet === '@frog', bird = pet === '@penguin';
  const eye = (cx: number, cy: number) => {
    const dark = panda ? '#201e37' : '#32253b';
    if (mood === 'happy' || mood === 'sleepy') return <path d={'M'+(cx-6)+' '+cy+'q6 '+(mood==='happy'?-9:6)+' 12 0'}
      stroke={panda ? cream : ink} fill="none" strokeWidth="3.2"/>;
    return <g className="cat-eye" style={{ transformOrigin: cx+'px '+cy+'px' }} stroke="none">
      <ellipse cx={cx} cy={cy} rx={frog ? 7.5 : 5.7} ry={frog ? 9 : 7.4} fill={dark}/>
      <circle cx={cx+1.5} cy={cy-2.6} r="2.35" fill="white"/>
      <circle cx={cx-1.7} cy={cy+3.2} r="1.3" fill={light}/>
    </g>;
  };
  const cheeks = (x:number,y:number) => <g fill="#ff959f" opacity=".72" stroke="none">
    <ellipse cx={x} cy={y} rx="8" ry="4"/><ellipse cx={160-x} cy={y} rx="8" ry="4"/>
  </g>;
  const mouth = mood==='worried' ? <path d="M74 96q6-7 12 0" fill="none"/> :
    <path d="M72 92q4 5 8-1 4 6 8 1" fill="none" strokeWidth="2.5"/>;
  return <svg viewBox="0 0 160 150" aria-hidden="true" className={'creature pose-'+pose+' mood-'+mood+(still?' still':'')}>
    <defs><CelFur id={id} light={light} mid={mid} deep={deep}/></defs>
    <ellipse cx="80" cy="141" rx="49" ry="5.5" fill="#342344" opacity=".18"/>
    <g fill={fur} stroke={ink} strokeWidth="2.8" strokeLinejoin="round" strokeLinecap="round">
      {fox && <g className="cat-tail"><path d="M101 124C114 95 144 112 148 72Q166 104 139 130Q120 144 101 124Z"/>
        <path d="M148 77Q158 100 145 117L140 108 134 113 133 99Q145 93 148 77" fill={cream} stroke="none"/></g>}
      {bunny && <circle className="cat-tail" cx="124" cy="119" r="14"/>}
      <g className="cat-body">
        <path d="M48 93Q23 130 50 139Q80 145 110 139Q137 130 112 93Z" fill={panda?ink:fur}/>
        <ellipse cx="80" cy="120" rx="25" ry="19" fill={cream} stroke="none"/>
        {bird ? <>
          <g fill="#ffb344"><ellipse cx="57" cy="137" rx="17" ry="6.5"/><ellipse cx="103" cy="137" rx="17" ry="6.5"/></g>
          <path d="M40 95Q15 117 27 126Q36 130 50 111M120 95Q145 117 133 126Q124 130 110 111" fill="#4b6499"/>
        </> : <>
          <g fill={panda?ink:frog?mid:cream}><ellipse cx="53" cy="132" rx="14" ry="10"/><ellipse cx="107" cy="132" rx="14" ry="10"/></g>
          {!panda && <path d="M49 136v4m7-3v4m48-4v4m7-5v4" strokeWidth="1.8"/>}
        </>}
        {fox && <>
          <path d="M43 104Q80 117 117 104L112 116Q80 128 48 116Z" fill="#279883"/>
          <path d="M93 113L117 123L112 136Q97 134 87 119Z" fill="#4fd1ae"/>
          <path d="M104 120l-5 10" stroke={cream} strokeWidth="3"/>
        </>}
        {bunny && <g fill="#ff7293"><path d="M79 116Q50 99 62 129L80 121L98 129Q110 99 79 116Z"/><circle cx="80" cy="119" r="6"/></g>}
        {bird && <><path d="M42 102Q80 114 118 102L116 114Q80 125 44 114Z" fill="#f96850"/>
          <path d="M94 109Q95 128 107 132L119 125L105 107Z" fill="#ff8066"/></>}
        {panda && <g className="cat-tail">
          <path d="M96 137L110 94L118 98L104 139Z" fill="#92cd57"/>
          <path d="M106 108Q122 98 134 110Q117 121 106 108M106 115Q87 112 89 100Q103 99 106 115" fill="#78b852"/>
          <ellipse cx="100" cy="126" rx="10" ry="8" fill="#48455b"/>
        </g>}
        <g className="cat-head">
          {fox && <>
            <path d="M30 66Q19 35 27 9Q46 14 63 38Q80 34 97 38Q114 14 133 9Q141 35 130 66L143 84L131 86L138 95Q113 113 80 113Q47 113 22 95L29 86L17 84Z"/>
            <path d="M35 56Q28 35 32 23L53 43ZM125 56Q132 35 128 23L107 43Z" fill="#ac5051" strokeWidth="2"/>
            <path d="M27 92L37 84L29 81Q49 60 74 84Q80 88 86 84Q111 60 131 81L123 84L133 92Q109 110 80 110T27 92" fill={cream} stroke="none"/>
            <path d="M49 66l10-4m42 0 10 4" stroke={cream} strokeWidth="4"/>
            {eye(56,80)}{eye(104,80)}{cheeks(42,91)}{mouth}
            <path d="M75 86Q80 84 85 86L80 90Z" fill={ink}/>
          </>}
          {bunny && <>
            <g className="cat-tail" style={{transformOrigin:'80px 66px'}}><path d="M44 63Q16 7 46 6Q61 5 69 54M91 54Q100 4 114 6Q143 7 116 63"/>
              <path d="M51 52Q34 12 47 17Q55 19 60 50M100 50Q105 19 113 17Q126 12 109 52" fill="#ffb5c8" stroke="none"/></g>
            <path d="M31 75Q38 45 80 45T129 75Q149 114 80 114T31 75Z"/>
            {eye(57,81)}{eye(103,81)}{cheeks(43,93)}{mouth}
            <path d="M77 86h6l-3 3Z" fill="#ff96ab" strokeWidth="2"/>
            <g transform="rotate(20 113 55)"><path d="M103 53Q103 44 114 46Q127 46 124 56Q115 78 103 53Z" fill="#ff6284"/>
              <path d="M106 43L112 44L115 39L118 45L124 45L115 51Z" fill="#89d775" strokeWidth="2"/>
              <path d="M110 54v1m8-1v1m-4 4v1" stroke={cream} strokeWidth="2"/></g>
          </>}
          {bird && <>
            <path d="M30 77Q31 32 80 32T130 77Q140 111 80 111T30 77Z"/>
            <path d="M38 83C38 56 71 54 80 71C89 54 122 56 122 83Q122 107 80 107T38 83Z" fill={cream} stroke="none"/>
            {eye(58,81)}{eye(102,81)}{cheeks(49,93)}
            <path d="M70 89Q80 79 90 89Q80 102 70 89Z" fill="#ffc34f" strokeWidth="2.3"/>
            <g className="cat-tail" style={{transformOrigin:'80px 56px'}}><circle cx="75" cy="14" r="11" fill="#f2ffff"/>
            <path d="M32 51Q43 16 78 19Q117 16 128 51Z" fill="#55a5ff"/>
            <path d="M57 42Q59 30 67 25M84 25L86 43M100 29L107 44" stroke="#a3dcff" fill="none" strokeWidth="4"/>
            <rect x="26" y="43" width="108" height="16" rx="8" fill="#9bdbff"/></g>
          </>}
          {frog && <>
            <g className="cat-tail" style={{transformOrigin:'80px 44px'}}><path d="M79 49L80 29"/>
              <path d="M80 32Q60 36 58 15Q76 11 80 32Q82 8 106 10Q105 32 80 32Z" fill="#94d851"/></g>
            <path d="M25 68Q20 22 52 29Q65 31 70 44H90Q95 31 108 29Q140 22 135 68Q154 113 80 113T25 68Z"/>
            <ellipse cx="80" cy="93" rx="43" ry="17" fill="#f4ffce" stroke="none"/>
            <g fill={cream} strokeWidth="2"><circle cx="48" cy="56" r="18"/><circle cx="112" cy="56" r="18"/></g>
            {eye(48,55)}{eye(112,55)}{cheeks(41,82)}
            <path d={mood==='worried'?'M68 93Q80 83 92 93':'M66 87Q80 100 94 87'} fill="none"/>
            <path d="M76 73v1m7-1v1" strokeWidth="2.3"/>
            <g fill="#8ee39d"><path d="M54 110q-5 18 6 20l8-2-2-14m40-4q5 18-6 20l-8-2 2-14"/></g>
          </>}
          {panda && <>
            <g fill="#49445e"><circle cx="40" cy="41" r="21"/><circle cx="120" cy="41" r="21"/></g>
            <g fill="#837a99" stroke="none"><circle cx="40" cy="41" r="11"/><circle cx="120" cy="41" r="11"/></g>
            <path d="M25 74Q29 31 80 31T135 74Q144 111 80 111T25 74Z"/>
            <g stroke="none" fill="#49445e"><ellipse cx="55" cy="78" rx="15" ry="19" transform="rotate(34 55 78)"/><ellipse cx="105" cy="78" rx="15" ry="19" transform="rotate(-34 105 78)"/></g>
            {eye(56,78)}{eye(104,78)}{cheeks(36,94)}{mouth}
            <path d="M75 85Q80 82 85 85L80 89Z" fill={ink}/>
          </>}
        </g>
      </g>
    </g>
    {mood==='sleepy' && <text x="131" y="35" fill={ink} stroke="white" paintOrder="stroke" strokeWidth="2.5" fontSize="16" fontWeight="bold">z<tspan dy="-11">Z</tspan></text>}
    {mood==='worried' && <path d="M138 46q-14 18 0 18t0-18" stroke={ink} strokeWidth="2" fill="#7ddcff"/>}
  </svg>;
}
