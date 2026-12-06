import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Pet } from './Pet.js';
import './pet.css';
createRoot(document.getElementById('pet-root')!).render(<StrictMode><Pet /></StrictMode>);
