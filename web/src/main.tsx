import { createRoot } from 'react-dom/client';
import { App } from './App';
import { connect, explain } from './api';
import './style.css';

const root = createRoot(document.getElementById('root')!);
connect().then(() => root.render(<App />), (e) => root.render(<p className="center" role="alert">{explain(e)}</p>));
