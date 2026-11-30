// If a screen breaks, show a way back instead of a blank page. An online duel picks up where it
// was after the reload (the room keeps every move), and saves are already on the phone.
import { Component, type ComponentChildren } from 'preact';

export class CrashGuard extends Component<{ children: ComponentChildren }, { broke: boolean }> {
  state = { broke: false };

  static getDerivedStateFromError() {
    return { broke: true };
  }

  componentDidCatch(err: unknown) {
    console.error('screen crashed', err);
  }

  render() {
    if (!this.state.broke) return this.props.children;
    return (
      <div class="crash" role="alert">
        <h2>Something went wrong</h2>
        <p>Your progress is saved. An online duel carries on where it was.</p>
        <button class="go" onClick={() => location.reload()}>
          Reload the game
        </button>
      </div>
    );
  }
}
