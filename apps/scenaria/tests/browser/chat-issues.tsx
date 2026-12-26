import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Chat, ChatHistory, type IssueEntry } from '../../studio/home/Jobs.tsx';
import { jobClient } from '../../../../libs/scenaria/job-client/index.ts';

const job = { jobId: 'build', requestId: 'confirm', attempt: 2 };
const older: IssueEntry = { ...job, sequence: 1,
  message: { kind: 'issue', text: 'Inspect the frame', issueId: 'opening', elementId: 'frame' } };
const chat = { before: 3, entries: [{ ...older, sequence: 3,
  message: { ...older.message, issueId: 'other', text: 'Other report' } }] };
const snapshot = { projectId: 'garden', cursor: 3, jobs: [], chat };
const client = {
  ...jobClient('garden', 'synthetic', new AbortController().signal),
  history: async () => ({ entries: [older], before: null }),
};

function Example() {
  const [selected, select] = useState('');
  const [view, changeView] = useState(0);
  return <ChatHistory initial={chat}>
    <button onClick={() => changeView(view + 1)}>Switch view</button>
    <Chat key={view} snapshot={snapshot} client={client} expire={() => select('expired')}
      renderIssue={({ message, sequence, jobId, attempt }) => message.issueId === 'other' ? (view ? null : false) :
        <button onClick={() => select([jobId, attempt, sequence, message.issueId, message.elementId].join('/'))}>
          {message.text}
        </button>} />
    <output>{selected}</output>
  </ChatHistory>;
}

createRoot(document.body.appendChild(document.createElement('div'))).render(<Example />);
