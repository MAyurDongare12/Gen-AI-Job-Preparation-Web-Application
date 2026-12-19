import React, { Suspense } from "react";

const RouteSuspense = ({ children }) => (
  <Suspense
    fallback={
      <div style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '60vh',
        color: '#38bdf8',
        fontSize: '0.9rem',
        fontWeight: 600,
        gap: '0.75rem'
      }}>
        <div style={{
          width: '22px',
          height: '22px',
          border: '2px solid rgba(56, 189, 248, 0.2)',
          borderTopColor: '#38bdf8',
          borderRadius: '50%',
          animation: 'spin 0.6s linear infinite'
        }} />
        <span>Loading Experience...</span>
      </div>
    }
  >
    {children}
  </Suspense>
);

export default RouteSuspense;
