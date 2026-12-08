import React, { useEffect, useState, Suspense, lazy } from 'react';
import { BrowserRouter as Router, Route, Routes, Link, useNavigate, useLocation, Navigate } from 'react-router-dom';
import { Code2, BookOpen, Settings, PlusCircle, LogIn, Database, LogOut, LayoutDashboard, Users, AlertTriangle, CreditCard, Briefcase, CalendarClock, Menu, X } from 'lucide-react';
import ProblemListPage from './pages/ProblemListPage';
import HomePage from './pages/HomePage';
import AssessmentListPage from './pages/AssessmentListPage';
const AssessmentManagementPage = lazyPage(() => import('./pages/AssessmentManagementPage'));
const AddAssessmentPage = lazyPage(() => import('./pages/AddAssessmentPage'));
const EditAssessmentPage = lazyPage(() => import('./pages/EditAssessmentPage'));
import AssessmentDetailsPage from './pages/AssessmentDetailsPage';
const AssessmentPreviewPage = lazyPage(() => import('./pages/AssessmentPreviewPage'));
import AssessmentWorkspace from './pages/AssessmentWorkspace';
const AssessmentResultPage = lazyPage(() => import('./pages/AssessmentResultPage'));
const AssessmentResultsPage = lazyPage(() => import('./pages/AssessmentResultsPage'));
const GradeSubjectivePage = lazyPage(() => import('./pages/GradeSubjectivePage'));
const DrivesPage = lazyPage(() => import('./pages/DrivesPage'));
const DriveDetailPage = lazyPage(() => import('./pages/DriveDetailPage'));
const DriveManagementPage = lazyPage(() => import('./pages/DriveManagementPage'));
const AddDrivePage = lazyPage(() => import('./pages/AddDrivePage'));
const EditDrivePage = lazyPage(() => import('./pages/EditDrivePage'));
const DrivePipelinePage = lazyPage(() => import('./pages/DrivePipelinePage'));
const MyInterviewsPage = lazyPage(() => import('./pages/MyInterviewsPage'));
const ExternalInterviewPage = lazyPage(() => import('./pages/ExternalInterviewPage'));
// Lazy-loaded: pulls in monaco-editor + yjs directly (not via the CDN loader the rest of
// the app's Monaco usage goes through - see InterviewRoom.jsx), which nothing else needs.
const InterviewRoomPage = lazy(() => import('./pages/InterviewRoomPage'));
const QuestionBankPage = lazyPage(() => import('./pages/QuestionBankPage'));
const AddQuestionPage = lazyPage(() => import('./pages/AddQuestionPage'));
const EditQuestionPage = lazyPage(() => import('./pages/EditQuestionPage'));
const AssessmentAttemptDetailPage = lazyPage(() => import('./pages/AssessmentAttemptDetailPage'));
const ProblemPage = lazyPage(() => import('./pages/ProblemPage'));
const AddProblemPage = lazyPage(() => import('./pages/AddProblemPage'));
const EditProblemPage = lazyPage(() => import('./pages/EditProblemPage'));
import LoginPage from './pages/LoginPage';
import SignupPage from './pages/SignupPage';
const BillingPage = lazyPage(() => import('./pages/BillingPage'));
const ApiKeysPage = lazyPage(() => import('./pages/ApiKeysPage'));
const MySubmissionsPage = lazyPage(() => import('./pages/MySubmissionsPage'));
const SystemDashboardPage = lazyPage(() => import('./pages/SystemDashboardPage'));
const UserManagementPage = lazyPage(() => import('./pages/UserManagementPage'));
const ProfilePage = lazyPage(() => import('./pages/ProfilePage'));
import { auth, system } from './api';
import { roleInfo } from './utils/roles';
import ToastHost from './components/ToastHost';
import ConfirmHost from './components/ConfirmHost';

// Pages other than the first-screen and exam ones load on first visit instead of in the main
// bundle. After a new deploy an open tab can ask for a chunk that no longer exists; reload once
// to pick up the new build (the flag stops a loop if the failure is something else).
function lazyPage(load) {
    return lazy(() => load().then(
        (mod) => { try { sessionStorage.removeItem('chunk-reload'); } catch { /* storage blocked */ } return mod; },
        (err) => {
            let first = false;
            try { first = !sessionStorage.getItem('chunk-reload'); if (first) sessionStorage.setItem('chunk-reload', '1'); } catch { /* storage blocked */ }
            if (first) { window.location.reload(); return new Promise(() => {}); }
            throw err;
        }
    ));
}


function AppContent() {
    const navigate = useNavigate();
    const location = useLocation();
    const [user, setUser] = useState(() => {
        try {
            const raw = localStorage.getItem('user');
            return raw ? JSON.parse(raw) : null;
        } catch {
            return null;
        }
    });

    const [banner, setBanner] = useState(null);

    const fetchBanner = async () => {
        try {
            const res = await system.getBanner();
            if (res.data && res.data.active) {
                setBanner(res.data);
            } else {
                setBanner(null);
            }
        } catch (err) {
            console.error("Failed to fetch system banner", err);
        }
    };

    useEffect(() => {
        fetchBanner();
        const interval = setInterval(fetchBanner, 30000);
        window.addEventListener("refresh-banner", fetchBanner);
        return () => {
            clearInterval(interval);
            window.removeEventListener("refresh-banner", fetchBanner);
        };
    }, []);

    useEffect(() => {
        const syncAuth = () => {
            try {
                const raw = localStorage.getItem('user');
                const newUser = raw ? JSON.parse(raw) : null;
                
                // If the user was logged in but now isn't (e.g. token expired), 
                // and we are on a protected route, redirect to login.
                if (user && !newUser) {
                    const protectedRoutes = ['/add-problem', '/my-submissions', '/assessments', '/assessment-attempt', '/admin', '/drives', '/my-interviews', '/interview-room'];
                    if (protectedRoutes.some(path => window.location.pathname.startsWith(path))) {
                        navigate('/login');
                    }
                }
                
                setUser(newUser);
            } catch {
                setUser(null);
            }
        };

        const handleStorage = (e) => {
            if (e.key === 'user' || e.key === 'token' || e.key === null) {
                syncAuth();
            }
        };

        window.addEventListener('auth-change', syncAuth);
        window.addEventListener('storage', handleStorage);

        return () => {
            window.removeEventListener('auth-change', syncAuth);
            window.removeEventListener('storage', handleStorage);
        };
    }, [user, navigate]);

    // The cached user can belong to an earlier account (another tab signed in as someone else
    // replaces the cookie, not this tab's copy). Ask the server who the cookie belongs to on
    // load and on each page change, so the role badge and the role-based links are right.
    useEffect(() => {
        if (!user) return;
        let cancelled = false;
        auth.me().then((res) => {
            const fresh = res.data?.user;
            if (cancelled || !fresh) return;
            if (fresh.id !== user.id || fresh.role !== user.role || fresh.name !== user.name) {
                const { id, name, email, role, usn, section, collegeId } = fresh;
                const next = { id, name, email, role, usn, section, collegeId };
                localStorage.setItem('user', JSON.stringify(next));
                setUser(next);
            }
        }).catch(() => { /* a 401 is handled by the api interceptor */ });
        return () => { cancelled = true; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [location.pathname]);

    const handleLogout = async () => {
        // The auth cookie is httpOnly - only the backend can clear it.
        try {
            await auth.logout();
        } catch {
            // Proceed with client-side cleanup regardless - worst case the cookie
            // outlives this session until it naturally expires.
        }
        localStorage.removeItem('user');
        setUser(null);
        window.dispatchEvent(new Event('auth-change'));
        navigate('/login');
    };

    const canCreateProblem = user && (user.role === 'admin' || user.role === 'faculty' || user.role === 'superadmin');
    const isCollegeAdmin = user && (user.role === 'admin' || user.role === 'superadmin');

    // The nav collapses into a menu button when its links would not fit on one line: staff
    // have 11 links, everyone else at most 5.
    const collapseQuery = canCreateProblem ? '(max-width: 1399px)' : '(max-width: 899px)';
    const [navCollapsed, setNavCollapsed] = useState(() => window.matchMedia(collapseQuery).matches);
    const [menuOpen, setMenuOpen] = useState(false);
    useEffect(() => {
        const mq = window.matchMedia(collapseQuery);
        const update = () => setNavCollapsed(mq.matches);
        update();
        mq.addEventListener('change', update);
        return () => mq.removeEventListener('change', update);
    }, [collapseQuery]);
    useEffect(() => { setMenuOpen(false); }, [location.pathname, navCollapsed]);

    const NavLink = ({ to, children, icon: Icon }) => {
        const isActive = location.pathname === to;
        return (
            <Link to={to} className={isActive ? 'active' : ''} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                {Icon && <Icon size={18} />}
                <span>{children}</span>
            </Link>
        );
    };

    const isAssessmentRoute = location.pathname.includes('/assessment-attempt/') && !location.pathname.includes('/result');

    useEffect(() => {
        // Global handler to prevent scrolling over number inputs from changing their values
        const handleWheel = () => {
            if (document.activeElement.type === 'number') {
                document.activeElement.blur();
            }
        };
        window.addEventListener('wheel', handleWheel);
        return () => window.removeEventListener('wheel', handleWheel);
    }, []);

    const RequireAuth = ({ children }) => user ? children : <Navigate to="/login" replace />;
    const RequireRole = ({ roles, children }) => user && roles.includes(user.role)
        ? children
        : <Navigate to={user ? "/" : "/login"} replace />;
    const RequireStudent = ({ children }) => <RequireRole roles={['student']}>{children}</RequireRole>;
    const RequireStaff = ({ children }) => <RequireRole roles={['admin', 'faculty', 'superadmin']}>{children}</RequireRole>;

    return (
        <>
            <ToastHost />
            <ConfirmHost />
            {banner && (
                <div className={`system-incident-banner banner-${banner.type}`} style={{
                    backgroundColor: banner.type === 'error' ? 'var(--error)' : banner.type === 'warning' ? 'var(--warning)' : 'var(--primary)',
                    color: '#fff',
                    padding: '10px 20px',
                    textAlign: 'center',
                    fontWeight: 'bold',
                    fontSize: '0.95rem',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '10px',
                    zIndex: 9999,
                    position: 'relative',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.3)',
                    borderBottom: '1px solid rgba(255,255,255,0.1)'
                }}>
                    <AlertTriangle size={18} />
                    <span>{banner.message}</span>
                </div>
            )}
            <div className={`header${navCollapsed ? ' collapsed' : ''}`}>
                <h1>
                    <Link to="/" className="brand">
                        <Code2 size={28} />
                        <span>Placement Assessment</span>
                    </Link>
                </h1>
                {!isAssessmentRoute && navCollapsed && (
                    <button
                        type="button"
                        className="nav-toggle"
                        aria-label={menuOpen ? 'Close menu' : 'Open menu'}
                        aria-expanded={menuOpen}
                        aria-controls="main-nav"
                        onClick={() => setMenuOpen((open) => !open)}
                    >
                        {menuOpen ? <X size={22} /> : <Menu size={22} />}
                    </button>
                )}
                {!isAssessmentRoute && (
                <nav id="main-nav" className={menuOpen ? 'open' : ''}>
                    <div className="nav-links">
                        <NavLink to="/problems" icon={BookOpen}>Problems</NavLink>
                        {user && <NavLink to="/assessments" icon={LayoutDashboard}>Assessments</NavLink>}
                        {user && <NavLink to="/drives" icon={Briefcase}>Drives</NavLink>}
                        {user && <NavLink to="/my-interviews" icon={CalendarClock}>My Interviews</NavLink>}
                        {canCreateProblem && (
                            <NavLink to="/admin/assessments" icon={Settings}>Manage</NavLink>
                        )}
                        {canCreateProblem && (
                            <NavLink to="/admin/drives" icon={Briefcase}>Drives Admin</NavLink>
                        )}
                        {canCreateProblem && (
                            <NavLink to="/admin/users" icon={Users}>Users</NavLink>
                        )}
                        {canCreateProblem && (
                            <NavLink to="/admin/system" icon={Database}>System</NavLink>
                        )}
                        {isCollegeAdmin && (
                            <NavLink to="/admin/billing" icon={CreditCard}>Billing</NavLink>
                        )}
                        {canCreateProblem && (
                            <NavLink to="/add-problem" icon={PlusCircle}>Add Problem</NavLink>
                        )}
                        {!user && (
                            <NavLink to="/login" icon={LogIn}>Login</NavLink>
                        )}
                        {user && (
                            <NavLink to="/my-submissions" icon={Code2}>My Submissions</NavLink>
                        )}
                    </div>
                    {user && (
                        <Link
                            to="/profile"
                            className="role-badge"
                            style={{ '--role-color': roleInfo(user.role).color }}
                            title={`Signed in as ${user.name || user.email} (${roleInfo(user.role).label}). Open your profile.`}
                            onClick={() => setMenuOpen(false)}
                        >
                            <span className="role-badge-name">{user.name || user.email}</span>
                            <span>{roleInfo(user.role).label}</span>
                        </Link>
                    )}
                    {user && (
                        <button className="button button-outline logout-btn" onClick={handleLogout} style={{ padding: '6px 12px', fontSize: '0.85rem' }}>
                            <LogOut size={16} />
                            <span>Logout</span>
                        </button>
                    )}
                </nav>
                )}
            </div>
            <Suspense fallback={<div className="container" role="status">Loading...</div>}>
            <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/problems" element={<ProblemListPage user={user} />} />
                <Route path="/assessments" element={user ? <AssessmentListPage user={user} /> : <Navigate to="/login" replace />} />
                <Route path="/drives" element={<RequireAuth><DrivesPage /></RequireAuth>} />
                <Route path="/drives/:id" element={<RequireAuth><DriveDetailPage /></RequireAuth>} />
                <Route path="/my-interviews" element={<RequireAuth><MyInterviewsPage /></RequireAuth>} />
                <Route path="/interview/:token" element={<ExternalInterviewPage />} />
                <Route path="/interview-room/:slotId" element={<RequireAuth><Suspense fallback={<div className="container">Loading interview room...</div>}><InterviewRoomPage /></Suspense></RequireAuth>} />
                <Route path="/questions" element={<RequireStaff><QuestionBankPage user={user} /></RequireStaff>} />
                <Route path="/questions/add" element={<RequireStaff><AddQuestionPage user={user} /></RequireStaff>} />
                <Route path="/questions/:id/edit" element={<RequireStaff><EditQuestionPage user={user} /></RequireStaff>} />
                <Route path="/assessments/:id" element={<RequireAuth><AssessmentDetailsPage user={user} /></RequireAuth>} />
                <Route path="/assessment-attempt/:attemptId" element={<RequireStudent><AssessmentWorkspace user={user} /></RequireStudent>} />
                <Route path="/assessment-attempt/:attemptId/result" element={<RequireStudent><AssessmentResultPage user={user} /></RequireStudent>} />
                
                {/* Admin/Faculty Routes */}
                <Route path="/admin/assessments" element={<RequireStaff><AssessmentManagementPage /></RequireStaff>} />
                <Route path="/admin/assessments/add" element={<RequireStaff><AddAssessmentPage /></RequireStaff>} />
                <Route path="/admin/assessments/:id/edit" element={<RequireStaff><EditAssessmentPage /></RequireStaff>} />
                <Route path="/admin/assessments/:id/preview" element={<RequireStaff><AssessmentPreviewPage /></RequireStaff>} />
                <Route path="/admin/assessments/:id/results" element={<RequireStaff><AssessmentResultsPage /></RequireStaff>} />
                <Route path="/admin/assessments/:id/grading" element={<RequireStaff><GradeSubjectivePage /></RequireStaff>} />
                <Route path="/admin/assessment-attempt/:attemptId" element={<RequireStaff><AssessmentAttemptDetailPage /></RequireStaff>} />
                <Route path="/admin/drives" element={<RequireStaff><DriveManagementPage /></RequireStaff>} />
                <Route path="/admin/drives/add" element={<RequireStaff><AddDrivePage /></RequireStaff>} />
                <Route path="/admin/drives/:id/edit" element={<RequireStaff><EditDrivePage /></RequireStaff>} />
                <Route path="/admin/drives/:id/pipeline" element={<RequireStaff><DrivePipelinePage /></RequireStaff>} />
                <Route path="/admin/system" element={<RequireStaff><SystemDashboardPage user={user} /></RequireStaff>} />
                <Route path="/admin/users" element={<RequireStaff><UserManagementPage /></RequireStaff>} />
                <Route path="/admin/billing" element={<RequireRole roles={['admin', 'superadmin']}><BillingPage user={user} /></RequireRole>} />
                <Route path="/admin/api-keys" element={<RequireRole roles={['admin', 'superadmin']}><ApiKeysPage user={user} /></RequireRole>} />

                <Route path="/problems/:_id" element={<ProblemPage user={user} />} />
                <Route path="/add-problem" element={<RequireStaff><AddProblemPage user={user} /></RequireStaff>} />
                <Route path="/problems/:_id/edit" element={<RequireStaff><EditProblemPage user={user} /></RequireStaff>} />
                <Route path="/login" element={<LoginPage />} />
                <Route path="/signup" element={<SignupPage />} />
                <Route path="/my-submissions" element={<RequireAuth><MySubmissionsPage /></RequireAuth>} />
                <Route path="/profile" element={<RequireAuth><ProfilePage /></RequireAuth>} />
            </Routes>
            </Suspense>
        </>
    );
}

function App() {
    return (
        <Router>
            <AppContent />
        </Router>
    );
}

export default App;
