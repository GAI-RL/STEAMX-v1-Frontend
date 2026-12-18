import { HttpClient } from '@angular/common/http';
import { timeout, catchError, throwError, forkJoin } from 'rxjs';
import {
  Component,
  OnInit,
  ViewChild,
  ElementRef,
  AfterViewChecked,
  HostListener,
  ChangeDetectorRef,
} from '@angular/core';
import { environment } from '../../../../environments/environment';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router, RouterModule, ActivatedRoute, NavigationEnd } from '@angular/router';
import {
  ChatService,
  ChatSession,
  ChatMessage,
  SendMessageResponse,
} from '../../../core/services/chat.service';
import { SubjectService, Subject, Grade } from '../../../core/services/subject.service';
import { AuthService } from '../../../core/services/auth.service';
import { ChatSidebarComponent } from '../chat-sidebar/chat-sidebar';
import { ChatMessageComponent } from '../chat-message/chat-message';
import { User } from '../../../core/models/user.model';
import { SessionService } from '../../../core/services/session-service';

// Define a display message type that combines prompt and response for UI
interface DisplayMessage {
  id: string;
  session_id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  figures?: any[];
  exportPrompt?: string;
}

@Component({
  selector: 'app-chat-interface',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, ChatSidebarComponent, ChatMessageComponent],
  templateUrl: './chat-interface.html',
  styleUrl: './chat-interface.css',
})
export class ChatInterfaceComponent implements OnInit, AfterViewChecked {
  @ViewChild('messagesContainer') messagesContainer!: ElementRef;
  @ViewChild('messageInput') messageInput!: ElementRef;

  user: User | null = null;
  sessions: ChatSession[] = [];
  currentSession: ChatSession | null = null;
  currentSessionId: string | null = null;
  messages: DisplayMessage[] = [];
  currentMessage = '';
  loading = false;
  /** True while waiting for /api/extract after image upload (does not block textarea like `loading`). */
  ocrLoading = false;
  loadingSessions = false;
  sidebarCollapsed = true;
  inputFocused = false;
  inputMenuOpen = false;
  uploadedFileName: string = '';
  uploadedFileType: string = '';

  isRecording = false;
  isTranscribingVoice = false;
  private mediaRecorder: MediaRecorder | null = null;
  private audioChunks: Blob[] = [];

  stats = { plan: 'FREE' };
  sendError: { type: 'offline' | 'timeout' | 'server' | 'unknown'; message: string } | null = null;
  sessionError: 'auth' | 'network' | 'service' | null = null;
  private shouldScroll = false;
  private isFirstMessage = false;
  sendErrorMessage: string = '';

  // Grade/Subject Selection State
  selectedGrade: Grade | null = null;
  selectedSubject: Subject | null = null;
  availableSubjects: Subject[] = [];
  availableGrades: Grade[] = [];

  // TCF View State
  isTcfView = false;
  selectedTcfLevel: number | null = null;
  selectedProgram: 'REGULAR' | 'TCF' = 'REGULAR';
  selectedLevel: string | null = null;
  readonly tcfLevels = [
    {
      level: 1,
      themeClass: 'theme-level-1',
      badgeClass: 'badge-level-1',
      title: 'Digital & Professional Foundations',
      description: 'Build essential digital skills, professional habits and workplace readiness.',
      iconType: 'laptop',
    },
    {
      level: 2,
      themeClass: 'theme-level-2',
      badgeClass: 'badge-level-2',
      title: 'AI Tools, Data Science & Machine Learning',
      description:
        'Work with modern AI tools, learn data skills and explore machine learning concepts.',
      iconType: 'brain',
    },
    {
      level: 3,
      themeClass: 'theme-level-3',
      badgeClass: 'badge-level-3',
      title: 'Digital Media & Marketing OR No-Code Web Development',
      description:
        'Choose your track and gain hands-on skills in digital media & marketing or no-code web development.',
      iconType: 'megaphone',
    },
    {
      level: 4,
      themeClass: 'theme-level-4',
      badgeClass: 'badge-level-4',
      title: 'Advanced Specialization + Internship',
      description:
        'Advance your expertise, complete real-world projects and gain internship experience.',
      iconType: 'briefcase',
    },
  ];

  constructor(
    private chatService: ChatService,
    private subjectService: SubjectService,
    private authService: AuthService,
    private router: Router,
    private route: ActivatedRoute,
    private cdr: ChangeDetectorRef,
    private sessionService: SessionService,
    private http: HttpClient,
  ) {}

  ngOnInit(): void {
    this.user = this.authService.currentUserValue;
    if (this.user) {
      this.stats.plan = (this.user.subscription_tier || 'free').toUpperCase();
    }

    // Load grades and subjects from API
    this.loadGradesAndSubjects();

    this.loadingSessions = true;
    this.chatService.getAllSessions().subscribe({
      next: (sessions) => {
        this.sessions = sessions.sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
        );
        this.loadingSessions = false;

        const initialId = this.route.snapshot.params['id'];
        if (initialId && initialId !== this.currentSessionId) {
          this.loadSession(initialId);
        }
      },
      error: (err) => {
        console.error('Error loading sessions:', err);
        this.loadingSessions = false;
        if (err.status === 401 || err.status === 403) {
          this.sessionError = 'auth';
          this.cdr.detectChanges();
          this.sessionService.triggerSessionExpired();
        } else if (err.status === 521) {
          this.sessionError = 'service';
          this.cdr.detectChanges();
        } else {
          this.sessionError = 'network';
          this.cdr.detectChanges();
        }
      },
    });

    this.checkIfTcfRoute();
    this.router.events.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.checkIfTcfRoute();
      }
    });

    this.route.params.subscribe((params) => {
      const sessionId = params['id'];
      if (sessionId && sessionId !== this.currentSessionId && !this.isFirstMessage) {
        this.loadSession(sessionId);
      }
    });
  }

  loadGradesAndSubjects(): void {
    this.subjectService.getGrades().subscribe({
      next: (grades) => {
        this.availableGrades =
          grades && grades.length > 0
            ? grades
            : [
                { id: '21b69762-0c8c-45ba-981c-2157f45259e1', level: 0, display_name: 'TCF' },
                { id: '9', level: 9, display_name: 'Class 9' },
                { id: '10', level: 10, display_name: 'Class 10' },
                { id: '11', level: 11, display_name: 'Class 11' },
                { id: '12', level: 12, display_name: 'Class 12' },
              ];
      },
      error: (err) => {
        console.error('Error loading grades:', err);
        this.availableGrades = [
          { id: '21b69762-0c8c-45ba-981c-2157f45259e1', level: 0, display_name: 'TCF' },
          { id: '9', level: 9, display_name: 'Class 9' },
          { id: '10', level: 10, display_name: 'Class 10' },
          { id: '11', level: 11, display_name: 'Class 11' },
          { id: '12', level: 12, display_name: 'Class 12' },
        ];
      },
    });

    this.subjectService.getSubjects().subscribe({
      next: (subjects) => {
        const activeSubjects = subjects ? subjects.filter((s) => s.is_active) : [];
        this.availableSubjects =
          activeSubjects.length > 0 ? activeSubjects : this.getFallbackSubjects();
      },
      error: (err) => {
        console.error('Error loading subjects:', err);
        this.availableSubjects = this.getFallbackSubjects();
      },
    });
  }

  private getFallbackSubjects(): Subject[] {
    return [
      { id: 'english', name: 'English', icon: '📝', color: '#EC4899', is_active: true },
      { id: 'urdu', name: 'Urdu', icon: '✍️', color: '#14B8A6', is_active: true },
      { id: 'mathematics', name: 'Mathematics', icon: '📐', color: '#8B5CF6', is_active: true },
      { id: 'biology', name: 'Biology', icon: '🧬', color: '#22C55E', is_active: true },
      { id: 'physics', name: 'Physics', icon: '⚛️', color: '#F59E0B', is_active: true },
      { id: 'chemistry', name: 'Chemistry', icon: '🧪', color: '#10B981', is_active: true },
      {
        id: 'computer-science',
        name: 'Computer Science',
        icon: '💻',
        color: '#3B82F6',
        is_active: true,
      },
      {
        id: 'pakistan-studies',
        name: 'Pakistan Studies',
        icon: '🇵🇰',
        color: '#F97316',
        is_active: true,
      },
      {
        id: 'islamic-studies',
        name: 'Islamic Studies',
        icon: '🕌',
        color: '#A855F7',
        is_active: true,
      },
      {
        id: 'tarjuma-tul-quran',
        name: 'Tarjuma tul Quran',
        icon: '📖',
        color: '#D97706',
        is_active: true,
      },
      {
        id: 'bdd2f7ad-73c1-4f2e-8874-579fea0725c4',
        name: 'TCF Level 1',
        icon: '📖',
        color: '#00687a',
        is_active: true,
      },
      {
        id: '7172e0db-3652-4ee0-a901-d41605fcbd74',
        name: 'TCF Level 2',
        icon: '📖',
        color: '#00687a',
        is_active: true,
      },
      {
        id: '00eb1e61-49dd-4a91-ba46-1bcc257e0f91',
        name: 'TCF Level 3',
        icon: '📖',
        color: '#00687a',
        is_active: true,
      },
      {
        id: '4452026d-b1a6-4de2-a31f-af6038221532',
        name: 'TCF Level 4',
        icon: '📖',
        color: '#00687a',
        is_active: true,
      },
    ];
  }

  ngAfterViewChecked(): void {
    if (this.shouldScroll) {
      this.scrollToBottom();
      this.shouldScroll = false;
    }
  }

  loadSession(sessionId: string): void {
    if (this.isTcfView) {
      this.isTcfView = false;
      this.router.navigate(['/chat', sessionId]);
    }

    if (this.isFirstMessage && this.currentSessionId === sessionId) {
      return;
    }

    this.currentSessionId = sessionId;
    const hadMessages = this.messages.length > 0;
    if (!hadMessages) {
      this.loading = true;
    }

    this.chatService.getSession(sessionId).subscribe({
      next: (response) => {
        this.currentSession = response.session;

        // Restore context if session has grade/subject
        if (response.session?.grade_id) {
          const matchedGrade = this.availableGrades.find((g) => g.id === response.session.grade_id);
          if (matchedGrade) {
            this.selectedGrade = matchedGrade;
            if (matchedGrade.display_name === 'TCF' || matchedGrade.level === 0) {
              this.selectedProgram = 'TCF';
            }
          }
        }
        if (response.session?.subject_id) {
          const matchedSubject = this.availableSubjects.find(
            (s) => s.id === response.session.subject_id,
          );
          if (matchedSubject) {
            this.selectedSubject = matchedSubject;
            if (matchedSubject.name.startsWith('TCF Level')) {
              this.selectedProgram = 'TCF';
              this.selectedLevel = matchedSubject.name.replace('TCF ', '');
              const m = matchedSubject.name.match(/\d+/);
              if (m) this.selectedTcfLevel = parseInt(m[0], 10);
            }
          }
        }

        // Convert Q&A pairs to display message format
        this.messages = [];
        (response.messages || []).forEach((qa: ChatMessage) => {
          // Add user message
          this.messages.push({
            id: `${qa.id}_user`,
            session_id: qa.session_id,
            role: 'user',
            content: qa.prompt,
            timestamp: qa.created_at,
            figures: [],
          });
          // Add assistant message
          this.messages.push({
            id: qa.id,
            session_id: qa.session_id,
            role: 'assistant',
            content: qa.response,
            timestamp: qa.created_at,
            figures: qa.figures || [],
            exportPrompt: qa.prompt,
          });
        });

        this.shouldScroll = true;
        this.loading = false;
        this.cdr.detectChanges();
      },
      error: (err) => {
        console.error('Error loading session:', err);
        this.loading = false;
        this.cdr.detectChanges();
        if (err.status === 401 || err.status === 403) {
          this.sessionService.triggerSessionExpired();
        }
      },
    });
  }

  createNewSession(): void {
    if (this.isTcfView || this.selectedProgram === 'TCF') {
      this.currentSession = null;
      this.currentSessionId = null;
      this.messages = [];
      this.loading = false;
      this.isFirstMessage = false;
      this.selectedLevel = null;
      this.selectedTcfLevel = null;
      this.selectedGrade = null;
      this.selectedSubject = null;
      this.sendErrorMessage = '';
      this.clearUploadedFile();
      this.router.navigate(['/tcf']);
      this.cdr.detectChanges();
      return;
    }
    this.currentSession = null;
    this.currentSessionId = null;
    this.messages = [];
    this.loading = false;
    this.isFirstMessage = false;
    this.cdr.detectChanges();
    setTimeout(() => {
      if (this.messageInput) this.messageInput.nativeElement.focus();
    }, 100);
  }

  sendMessage(fileIds?: string[]): void {
    if (!this.currentMessage.trim() || this.loading) return;

    // Check if subject and grade are selected (or TCF level)
    if (this.selectedProgram === 'TCF' || this.isTcfView) {
      if (!this.selectedLevel) {
        this.sendErrorMessage = 'Please select a TCF level before starting a chat.';
        return;
      }
    } else {
      if (!this.selectedGrade || !this.selectedSubject) {
        this.sendErrorMessage = 'Please select a grade and subject before starting a chat.';
        return;
      }
    }

    const userPrompt = this.currentMessage.trim();
    this.currentMessage = '';
    this.clearUploadedFile();

    if (this.messageInput) {
      this.messageInput.nativeElement.style.height = 'auto';
    }

    this.loading = true;
    this.sendError = null;

    if (!this.currentSessionId) {
      this.isFirstMessage = true;

      // Determine subjectId and gradeId based on program context
      const subjectId = this.selectedSubject?.id;
      const gradeId = this.selectedGrade?.id;

      if (!subjectId || !gradeId) {
        this.sendErrorMessage =
          this.selectedProgram === 'TCF'
            ? 'Please select a TCF level before starting a chat.'
            : 'Please select a grade and subject before starting a chat.';
        this.loading = false;
        return;
      }

      // Create session with selected subject and grade
      this.chatService.createNewSession(subjectId, gradeId).subscribe({
        next: (session) => {
          this.currentSessionId = session.id;
          this.currentSession = session;
          this.loadSessions(true);
          this.sendToSession(userPrompt, session.id, fileIds);
        },
        error: (err) => {
          console.error('Error creating session:', err);
          this.loading = false;
          this.isFirstMessage = false;
          if (err.status === 401 || err.status === 403) {
            this.sessionService.triggerSessionExpired();
          } else {
            this.sendErrorMessage = 'Failed to create chat session. Please try again.';
          }
        },
      });
    } else {
      this.sendToSession(userPrompt, this.currentSessionId, fileIds);
    }
  }

  private sendToSession(prompt: string, sessionId: string, fileIds?: string[]): void {
    this.sendErrorMessage = '';

    // Add user message to UI immediately
    const userMessage: DisplayMessage = {
      id: Date.now().toString(),
      session_id: sessionId,
      role: 'user',
      content: prompt,
      timestamp: new Date().toISOString(),
      figures: [],
    };
    this.messages.push(userMessage);
    this.shouldScroll = true;
    this.cdr.detectChanges();

    this.chatService.sendMessage(sessionId, prompt, fileIds).subscribe({
      next: (response: SendMessageResponse) => {
        // Add assistant message to UI
        const assistantMessage: DisplayMessage = {
          id: response.message_id,
          session_id: response.session_id,
          role: 'assistant',
          content: response.response,
          timestamp: response.created_at,
          figures: response.figures || [],
          exportPrompt: prompt,
        };

        this.messages.push(assistantMessage);
        this.shouldScroll = true;
        this.loading = false;

        if (this.isFirstMessage) {
          this.isFirstMessage = false;
          window.history.replaceState({}, '', `/chat/${sessionId}`);
        }

        this.cdr.detectChanges();
        this.loadSessions(true);

        if (this.currentSession && this.currentSession.title === 'New Conversation') {
          this.currentSession = {
            ...this.currentSession,
            title: prompt.length > 50 ? prompt.substring(0, 50) + '...' : prompt,
          };
        }
      },
      error: (err) => {
        console.error('Send message error:', err);
        this.messages.pop(); // Remove the user message on error
        this.loading = false;
        this.isFirstMessage = false;

        if (err.status === 401 || err.status === 403) {
          this.sessionService.triggerSessionExpired();
        } else if (err.status === 404) {
          this.sendErrorMessage =
            'AI service is temporarily unavailable. Please try again in a few moments';
        } else if (err.status === 429) {
          this.sendErrorMessage =
            'You have reached your usage limit. Please try again later or upgrade your plan.';
        } else if (err.status === 0) {
          this.sendErrorMessage = 'No internet connection. Please check your network.';
        } else if (err.status === 521) {
          this.sendErrorMessage = 'Web Server is currently down. Please try again later.';
        } else {
          this.sendErrorMessage = 'Something went wrong. Please try again.';
        }
        this.shouldScroll = true;
        this.cdr.detectChanges();
      },
    });
  }

  private checkIfTcfRoute(): void {
    this.isTcfView = this.router.url.includes('/tcf');
    if (this.isTcfView) {
      this.selectedProgram = 'TCF';
    } else {
      this.selectedProgram = 'REGULAR';
      this.selectedLevel = null;
      this.selectedTcfLevel = null;
    }
  }

  handleTcfSelected(): void {
    this.isTcfView = true;
    this.selectedProgram = 'TCF';
    this.selectedLevel = null;
    this.selectedTcfLevel = null;
    this.selectedGrade = null;
    this.selectedSubject = null;
    this.currentSession = null;
    this.currentSessionId = null;
    this.messages = [];
    this.sendErrorMessage = '';
    this.router.navigate(['/tcf']);
  }

  onTcfLevelClick(lvl: { level: number }): void {
    this.selectedTcfLevel = lvl.level;
    this.selectedProgram = 'TCF';
    this.selectedLevel = `Level ${lvl.level}`;

    // Find real database TCF Grade
    const tcfGrade = this.availableGrades.find(
      (g) => g.display_name === 'TCF' || g.level === 0,
    ) || {
      id: '21b69762-0c8c-45ba-981c-2157f45259e1',
      level: 0,
      display_name: 'TCF',
    };

    // Find real database TCF Level Subject
    const targetSubjectName = `TCF Level ${lvl.level}`;
    const tcfSubject = this.availableSubjects.find(
      (s) => s.name === targetSubjectName || s.name === `Level ${lvl.level}`,
    ) || {
      id: this.getTcfLevelSubjectId(lvl.level),
      name: targetSubjectName,
      icon: '📖',
      color: '#00687a',
      is_active: true,
    };

    this.selectedGrade = tcfGrade;
    this.selectedSubject = tcfSubject;

    this.sendErrorMessage = '';
    this.cdr.detectChanges();
    setTimeout(() => {
      if (this.messageInput) {
        this.messageInput.nativeElement.focus();
      }
    }, 100);
  }

  backToTcfLevels(): void {
    this.selectedTcfLevel = null;
    this.selectedLevel = null;
    this.selectedGrade = null;
    this.selectedSubject = null;
    this.sendErrorMessage = '';
    this.cdr.detectChanges();
  }

  private getTcfLevelSubjectId(level: number): string {
    const map: Record<number, string> = {
      1: 'bdd2f7ad-73c1-4f2e-8874-579fea0725c4',
      2: '7172e0db-3652-4ee0-a901-d41605fcbd74',
      3: '00eb1e61-49dd-4a91-ba46-1bcc257e0f91',
      4: '4452026d-b1a6-4de2-a31f-af6038221532',
    };
    return map[level] || 'bdd2f7ad-73c1-4f2e-8874-579fea0725c4';
  }

  isChatInputEnabled(): boolean {
    if (this.isTcfView || this.selectedProgram === 'TCF') {
      return !!this.selectedLevel;
    }
    return !!(this.selectedGrade && this.selectedSubject);
  }

  handleGradeSelected(grade: Grade): void {
    if (this.isTcfView || this.selectedProgram === 'TCF') {
      this.isTcfView = false;
      this.selectedProgram = 'REGULAR';
      this.selectedLevel = null;
      this.selectedTcfLevel = null;
      this.router.navigate(['/chat']);
    }
    const gradeChanged = this.selectedGrade?.id !== grade.id;
    this.selectedGrade = grade;

    if (gradeChanged) {
      this.selectedSubject = null;
      this.resetCurrentChatForSelectionChange();
    }
  }

  selectSubject(subject: Subject): void {
    const isSameSubject = this.selectedSubject?.id === subject.id;
    this.selectedSubject = isSameSubject ? null : subject;

    // Important: if the user changes the subject button, start a fresh session.
    // Otherwise the backend will keep using the old session's subject_id/grade_id.
    if (!isSameSubject) {
      this.resetCurrentChatForSelectionChange();
    }
  }

  private resetCurrentChatForSelectionChange(): void {
    this.currentSession = null;
    this.currentSessionId = null;
    this.messages = [];
    this.loading = false;
    this.isFirstMessage = false;
    this.sendErrorMessage = '';
    this.clearUploadedFile();
    window.history.replaceState({}, '', '/chat');
    this.cdr.detectChanges();
  }

  getSubjectClass(subjectName: string): string {
    const s = subjectName.toLowerCase();
    if (s.includes('biology')) return 'sub-biology';
    if (s.includes('chemistry')) return 'sub-chemistry';
    if (s.includes('physics')) return 'sub-physics';
    if (s.includes('mathematics') || s.includes('math')) return 'sub-math';
    if (s.includes('computer') || s.includes('cs') || s.includes('python')) return 'sub-cs';
    if (s.includes('english')) return 'sub-english';
    if (s.includes('urdu')) return 'sub-urdu';
    if (s.includes('islam') || s.includes('isl')) return 'sub-islamic';
    if (s.includes('pakistan') || s.includes('pak')) return 'sub-pakistan';
    if (s.includes('tarjuma') || s.includes('quran')) return 'sub-tarjuma';
    return 'sub-default';
  }

  getFilteredSubjects(): Subject[] {
    if (!this.selectedGrade) return [];

    const levelStr = this.selectedGrade.level?.toString() || this.selectedGrade.id;

    // Common subjects for all classes (9, 10, 11, 12)
    const commonIds = [
      'english',
      'urdu',
      'mathematics',
      'biology',
      'physics',
      'chemistry',
      'computer-science',
      'tarjuma-e-quran',
    ];

    let allowedIds: string[] = [];
    if (levelStr === '9' || levelStr === '11') {
      allowedIds = [...commonIds, 'islamic-studies'];
    } else if (levelStr === '10' || levelStr === '12') {
      allowedIds = [...commonIds, 'pakistan-studies'];
    } else {
      allowedIds = commonIds;
    }

    // Return subjects from availableSubjects that match these IDs
    return this.availableSubjects.filter((sub) => {
      const id = sub.id.toLowerCase();
      const name = sub.name.toLowerCase();

      return allowedIds.some(
        (allowed) =>
          id.includes(allowed) ||
          name.includes(allowed.replace('-', ' ')) ||
          allowed.includes(id) ||
          (allowed === 'tarjuma-e-quran' &&
            (id.includes('tarjuma') || id.includes('tq') || name.includes('quran'))) ||
          (allowed === 'islamic-studies' && (id.includes('isl') || name.includes('islam'))) ||
          (allowed === 'pakistan-studies' && (id.includes('pak') || name.includes('pakistan'))) ||
          (allowed === 'mathematics' && (id.includes('math') || name.includes('math'))) ||
          (allowed === 'computer-science' && (id.includes('comp') || name.includes('comp'))),
      );
    });
  }

  getPlaceholderText(): string {
    if (this.isTcfView || this.selectedProgram === 'TCF') {
      if (this.selectedLevel) {
        return `Ask anything about TCF ${this.selectedLevel}...`;
      }
      return 'Please select a TCF level above to start chatting...';
    }
    if (!this.selectedGrade) {
      return 'Please select your class in the sidebar...';
    }
    if (!this.selectedSubject) {
      return 'Please select a subject above to start tutoring...';
    }
    return 'Ask anything...';
  }

  dismissError(): void {
    this.sendError = null;
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.inputMenuOpen = false;
  }

  toggleInputMenu(): void {
    this.inputMenuOpen = !this.inputMenuOpen;
  }

  handleInputAction(action: string): void {
    this.inputMenuOpen = false;

    if (action === 'upload') {
      const input = document.createElement('input');

      input.type = 'file';

      // Allow multiple file types
      input.accept = `
      image/*,
      .pdf,
      .doc,
      .docx,
      .xls,
      .xlsx,
      .csv,
      .txt,
      .ppt,
      .pptx
    `;

      // Allow multiple files if needed
      input.multiple = true;

      input.onchange = (event: any) => {
        const files: FileList = event.target.files;

        if (files && files.length > 0) {
          Array.from(files).forEach((file: File) => {
            console.log('Selected File:', file.name, file.type);

            this.uploadedFileName = file.name;
            this.uploadedFileType = file.type;

            this.uploadFileToApi(file);
          });
        }
      };

      input.click();
    }
  }
  uploadFileToApi(file: File): void {
    if (!this.selectedGrade || !this.selectedSubject) {
      this.sendErrorMessage = 'Please select a grade and subject before uploading a file.';
      return;
    }

    const formData = new FormData();
    formData.append('file', file);

    const extractUrl = `${environment.ocrApiUrl}/api/extract`;
    const ocrTimeoutMs = 120_000;

    this.ocrLoading = true;
    this.sendErrorMessage = '';

    // Add a temporary processing message to the UI
    const tempMessageId = 'temp_file_' + Date.now();
    this.messages.push({
      id: tempMessageId,
      session_id: this.currentSessionId || 'temp',
      role: 'user',
      content: `📄 Processing file: ${file.name}...`,
      timestamp: new Date().toISOString(),
      figures: [],
    });
    this.shouldScroll = true;
    this.cdr.detectChanges();

    const ocrRequest = this.http
      .post<{ text?: string; data?: { text?: string } }>(extractUrl, formData)
      .pipe(timeout(ocrTimeoutMs));

    const uploadRequest = this.chatService.uploadFile(file);

    forkJoin({
      ocr: ocrRequest,
      upload: uploadRequest,
    })
      .pipe(
        catchError((error) => {
          console.error('[OCR/Upload] Request failed', error);
          return throwError(() => error);
        }),
      )
      .subscribe({
        next: (results) => {
          this.ocrLoading = false;

          // Remove the temporary processing message
          this.messages = this.messages.filter((m) => m.id !== tempMessageId);

          const response = results.ocr;
          const uploadRes = results.upload;

          const raw = response?.text ?? response?.data?.text;
          const extractedText = raw == null ? '' : String(raw);

          console.log('[OCR] Response length', extractedText.length);

          if (extractedText.trim()) {
            // Automatically send the extracted text as a prompt
            this.currentMessage = `📄 File: ${file.name}\n[OCR_TEXT]\n${extractedText}\n[/OCR_TEXT]`;
            this.sendMessage([uploadRes.file_id]);
          } else {
            this.sendErrorMessage = 'Could not extract text from the file.';
            this.cdr.detectChanges();
          }
        },
        error: (error) => {
          this.ocrLoading = false;
          this.clearUploadedFile();

          // Remove the temporary processing message
          this.messages = this.messages.filter((m) => m.id !== tempMessageId);

          const isTimeout = error?.name === 'TimeoutError';
          const status = error?.status;
          if (isTimeout || status === 0) {
            this.sendErrorMessage =
              'File processing is taking longer than expected. Please try again.';
          } else {
            this.sendErrorMessage = 'Unable to process this file. Please try again.';
          }

          this.cdr.detectChanges();
        },
      });
  }

  clearUploadedFile(): void {
    this.uploadedFileName = '';
    this.uploadedFileType = '';
  }

  toggleVoiceRecording(): void {
    if (this.isRecording) {
      this.stopRecording();
    } else {
      this.startRecording();
    }
  }

  startRecording(): void {
    navigator.mediaDevices
      .getUserMedia({ audio: true })
      .then((stream) => {
        this.isRecording = true;
        this.cdr.detectChanges();
        this.audioChunks = [];
        this.mediaRecorder = new MediaRecorder(stream);

        this.mediaRecorder.addEventListener('dataavailable', (event) => {
          if (event.data.size > 0) {
            this.audioChunks.push(event.data);
          }
        });

        this.mediaRecorder.addEventListener('stop', () => {
          const audioBlob = new Blob(this.audioChunks, { type: 'audio/webm' });
          this.transcribeAudio(audioBlob);
          stream.getTracks().forEach((track) => track.stop());
        });

        this.mediaRecorder.start();
      })
      .catch((error) => {
        console.error('Error accessing microphone:', error);
        this.sendErrorMessage = 'Could not access microphone. Please check permissions.';
        this.cdr.detectChanges();
      });
  }

  stopRecording(): void {
    if (this.mediaRecorder && this.isRecording) {
      this.isRecording = false;
      this.cdr.detectChanges();
      this.mediaRecorder.stop();
    }
  }

  transcribeAudio(blob: Blob): void {
    this.isTranscribingVoice = true;
    const formData = new FormData();
    formData.append('audio', blob, 'recording.webm');

    const apiUrl = environment.transcribeApiUrl || 'http://localhost:8501/api/transcribe';
    this.http
      .post<{ text: string; language: string }>(apiUrl, formData)
      .pipe(
        timeout(60000),
        catchError((error) => {
          console.error('Transcription error:', error);
          return throwError(() => error);
        }),
      )
      .subscribe({
        next: (res) => {
          this.isTranscribingVoice = false;
          if (res.text) {
            const separator = this.currentMessage.trim() ? ' ' : '';
            this.currentMessage = this.currentMessage + separator + res.text;
            this.cdr.detectChanges();
          }
        },
        error: (err) => {
          this.isTranscribingVoice = false;
          this.sendErrorMessage =
            'Transcription failed. Please make sure the STI backend is running on port 8501.';
          this.cdr.detectChanges();
        },
      });
  }
  loadSessions(silent = false): void {
    if (!silent) this.loadingSessions = true;
    this.chatService.getAllSessions().subscribe({
      next: (sessions) => {
        this.sessions = sessions.sort(
          (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
        );
        if (!silent) this.loadingSessions = false;
      },
      error: (err) => {
        console.error('Error loading sessions:', err);
        if (!silent) this.loadingSessions = false;
        if (err.status === 401 || err.status === 403) {
          this.sessionService.triggerSessionExpired();
        } else if (err.status === 521 || err.status === 0) {
          this.sessionError = 'service';
          this.cdr.detectChanges();
        } else {
          this.sessionError = 'network';
          this.cdr.detectChanges();
        }
      },
    });
  }

  handleDeleteSession(sessionId: string): void {
    this.chatService.deleteSession(sessionId).subscribe({
      next: () => {
        this.sessions = this.sessions.filter((s) => s.id !== sessionId);
        if (this.currentSessionId === sessionId) this.createNewSession();
      },
      error: (err) => {
        console.error('Error deleting session:', err);
        if (err.status === 401 || err.status === 403) {
          this.sessionService.triggerSessionExpired();
        }
      },
    });
  }

  clearCurrentChat(): void {
    if (!this.currentSessionId) {
      this.messages = [];
      return;
    }
    this.handleDeleteSession(this.currentSessionId);
  }

  toggleSidebar(): void {
    this.sidebarCollapsed = !this.sidebarCollapsed;
  }

  handleKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.sendMessage();
    }
  }

  onTextareaInput(event: Event): void {
    const textarea = event.target as HTMLTextAreaElement;
    textarea.style.height = 'auto';
    textarea.style.height = Math.min(textarea.scrollHeight, 200) + 'px';
  }

  usePrompt(prompt: string): void {
    this.currentMessage = prompt;
    setTimeout(() => {
      if (this.messageInput) {
        this.messageInput.nativeElement.focus();
        const textarea = this.messageInput.nativeElement;
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(textarea.scrollHeight, 200) + 'px';
      }
    }, 0);
  }

  hasAssistantReplyAfter(index: number): boolean {
    return this.messages[index + 1]?.role === 'assistant';
  }

  editUserMessage(content: string): void {
    // Strip out hidden OCR text when editing
    this.currentMessage = content.replace(/\[OCR_TEXT\][\s\S]*?\[\/OCR_TEXT\]/g, '').trim();
    setTimeout(() => {
      if (this.messageInput) {
        const textarea = this.messageInput.nativeElement;
        textarea.focus();
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(textarea.scrollHeight, 200) + 'px';
      }
    }, 0);
  }

  retryMessageAction(message: DisplayMessage): void {
    if (this.loading || this.ocrLoading) return;

    if (message.role === 'assistant') {
      this.loading = true;
      this.shouldScroll = true;
      this.cdr.detectChanges();

      this.chatService.regenerateResponse(message.id).subscribe({
        next: (res: any) => {
          message.content = res.response;
          if (res.figures) {
            message.figures = res.figures;
          }
          this.loading = false;
          this.cdr.detectChanges();
        },
        error: (err: any) => {
          console.error('Error regenerating response:', err);
          this.loading = false;
          this.sendErrorMessage = 'Failed to regenerate response. Please try again.';
          this.cdr.detectChanges();
        },
      });
    } else {
      this.currentMessage = message.content;
      this.sendMessage();
    }
  }

  copyUserMessage(content: string): void {
    if (!content) return;

    // Strip out hidden OCR text when copying
    const cleanContent = content.replace(/\[OCR_TEXT\][\s\S]*?\[\/OCR_TEXT\]/g, '').trim();

    navigator.clipboard?.writeText(cleanContent).catch(() => {
      // Keep fallback minimal without adding new UI noise.
      const temp = document.createElement('textarea');
      temp.value = cleanContent;
      document.body.appendChild(temp);
      temp.select();
      document.execCommand('copy');
      document.body.removeChild(temp);
    });
  }

  scrollToBottom(): void {
    try {
      this.messagesContainer.nativeElement.scrollTop =
        this.messagesContainer.nativeElement.scrollHeight;
    } catch {}
  }

  getUserMessageCount(): number {
    return this.messages.filter((m) => m.role === 'user').length;
  }

  getUserFirstName(): string {
    if (!this.user?.full_name) return 'there';
    return this.user.full_name.split(' ')[0];
  }

  getUserInitial(): string {
    if (!this.user?.full_name) return 'U';
    return this.user.full_name.charAt(0).toUpperCase();
  }

  // Handle authentication errors
  handleAuthError(): void {
    console.log('Authentication error detected - logging out');
    this.authService.logout();
    this.router.navigate(['/login']);
  }

  logout(): void {
    this.authService.logout();
    this.router.navigate(['/']);
  }
}
