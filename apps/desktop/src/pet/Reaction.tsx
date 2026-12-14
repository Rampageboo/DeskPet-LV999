export type Reaction = 'hover' | 'poke' | 'happy' | 'petting';

/** These same three drawings are exported as small sprites for the Win32 renderer. */
export function Mark({ reaction }: { reaction: Reaction }) {
  return <svg viewBox="0 0 40 40" aria-hidden="true" fill="#ffdc76" stroke="#643d4e"
    strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    {reaction === 'hover' ? <>
      <path d="M22 23 7 16Q3 14 6 10T13 9Z"/>
      <path d="M29 19 24 7Q23 3 28 3T33 8Z"/>
      <path d="M19 29 8 33Q4 34 4 29T9 25Z"/>
    </> : reaction === 'poke' ? <>
      <path d="M16 5Q18 20 30 21Q19 23 16 37Q14 24 3 21Q14 19 16 5Z"/>
      <path d="M31 2Q32 9 38 10Q32 11 31 18Q30 11 24 10Q30 9 31 2Z" fill="#fff3c4" strokeWidth="1.7"/>
    </> : <>
      <path d="M25 35C20 31 3 27 3 15C3 6 13 3 19 11C22 2 34 2 36 12C38 19 30 28 25 35Z" fill="#ff7298"/>
      <path d="M8 16Q7 12 11 12" fill="none" stroke="#ffebed" strokeWidth="3.2"/>
      <path d="M32 21Q33 28 39 29Q33 30 32 37Q31 30 25 29Q31 28 32 21Z" strokeWidth="1.7"/>
    </>}
  </svg>;
}
