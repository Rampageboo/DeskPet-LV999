import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Strip } from './Strip.js';
import './strip.css';
createRoot(document.getElementById('strip-root')!).render(<StrictMode><Strip /></StrictMode>);
