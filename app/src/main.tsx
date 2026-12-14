import { render } from 'preact';

function App() {
  return (
    <main style={{ padding: '2rem', fontFamily: 'system-ui' }}>
      <h1>Altitude</h1>
      <p>La première édition arrive.</p>
    </main>
  );
}

render(<App />, document.getElementById('app')!);
