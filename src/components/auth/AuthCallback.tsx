import { useEffect } from 'react';

/**
 * Old sign-in landing page. Sign-in now lands on /?signed_in=<time> directly;
 * this only forwards anyone still sent here, to a fresh URL so the browser
 * loads the current app rather than a cached copy.
 */
export function AuthCallback() {
  useEffect(() => {
    window.location.replace(`/?signed_in=${Date.now()}`);
  }, []);

  return (
    <div className="min-h-screen bg-gray-100 flex items-center justify-center">
      <div className="text-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto mb-4"></div>
        <p className="text-gray-600">Completing sign in...</p>
      </div>
    </div>
  );
}
