import { ADMIN_BASE_PATH } from '@chatbot/shared';

export function SettingsPage() {
  return (
    <div className="mx-auto max-w-[1040px] space-y-5 p-4 sm:p-6">
      <div className="console-panel overflow-hidden rounded-xl">
        <div className="border-b border-zinc-800/90 px-5 py-3.5">
          <h2 className="text-xs font-semibold text-zinc-100">Settings</h2>
        </div>
        <div className="space-y-2 p-5 text-xs leading-relaxed text-zinc-400">
          <p>
            Token pricing is configured per API key. Open{' '}
            <a href={`${ADMIN_BASE_PATH}/keys`} className="text-zinc-200 underline hover:text-white">
              API Keys
            </a>{' '}
            and edit a key to change its input/output $/token.
          </p>
        </div>
      </div>
    </div>
  );
}
