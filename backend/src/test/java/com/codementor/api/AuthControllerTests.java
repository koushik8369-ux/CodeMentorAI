package com.codementor.api;

import com.codementor.api.service.AuthService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.web.servlet.MockMvc;

import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.springframework.beans.factory.annotation.Value;

import java.nio.charset.StandardCharsets;
import java.util.Date;
import java.util.Map;

import static org.hamcrest.Matchers.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureMockMvc
@DirtiesContext(classMode = DirtiesContext.ClassMode.BEFORE_EACH_TEST_METHOD)
public class AuthControllerTests {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private AuthService authService;

    @Autowired
    private ObjectMapper objectMapper;

    @Value("${jwt.secret:CodeMentorAISecretKeyForJwtTokenGeneration2026Secure256BitsMinimum}")
    private String jwtSecret;

    @BeforeEach
    void setUp() {
        authService.clearDemoUsers();
    }

    @Test
    @DisplayName("3. Invalid email format returns HTTP 400 Bad Request")
    void testInvalidEmailReturns400() throws Exception {
        Map<String, String> payload = Map.of(
                "name", "Invalid Email User",
                "email", "not-a-valid-email",
                "password", "password123"
        );

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", is("Validation Failed")))
                .andExpect(jsonPath("$.details.email", notNullValue()));
    }

    @Test
    @DisplayName("4. Short password (< 8 chars) returns HTTP 400 Bad Request")
    void testShortPasswordReturns400() throws Exception {
        Map<String, String> payload = Map.of(
                "name", "Short Password User",
                "email", "short@example.com",
                "password", "short"
        );

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.error", is("Validation Failed")))
                .andExpect(jsonPath("$.details.password", containsString("at least 8 characters")));
    }

    @Test
    @DisplayName("Successful registration returns HTTP 201 Created without exposing password")
    void testRegistrationReturns201() throws Exception {
        Map<String, String> payload = Map.of(
                "name", "Koushik Gowda",
                "email", "koushik.api@example.com",
                "password", "password123"
        );

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.token", notNullValue()))
                .andExpect(jsonPath("$.user.email", is("koushik.api@example.com")))
                .andExpect(jsonPath("$.user.name", is("Koushik Gowda")))
                .andExpect(jsonPath("$.user.role", is("USER")))
                .andExpect(jsonPath("$.user.password").doesNotExist());
    }

    @Test
    @DisplayName("Duplicate email registration returns HTTP 409 Conflict")
    void testDuplicateEmailReturns409() throws Exception {
        Map<String, String> payload = Map.of(
                "name", "First User",
                "email", "duplicate.api@example.com",
                "password", "password123"
        );

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload)))
                .andExpect(status().isCreated());

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(payload)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.error", is("Duplicate Email")));
    }

    @Test
    @DisplayName("Successful login returns HTTP 200 OK with token")
    void testLoginReturns200() throws Exception {
        Map<String, String> registerPayload = Map.of(
                "name", "Login User",
                "email", "login.api@example.com",
                "password", "password123"
        );

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(registerPayload)))
                .andExpect(status().isCreated());

        Map<String, String> loginPayload = Map.of(
                "email", "login.api@example.com",
                "password", "password123"
        );

        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(loginPayload)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.token", notNullValue()))
                .andExpect(jsonPath("$.user.email", is("login.api@example.com")))
                .andExpect(jsonPath("$.user.password").doesNotExist());
    }

    @Test
    @DisplayName("Invalid login returns HTTP 401 Unauthorized")
    void testInvalidLoginReturns401() throws Exception {
        Map<String, String> registerPayload = Map.of(
                "name", "Registered User",
                "email", "known@example.com",
                "password", "correctPassword123"
        );

        mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(registerPayload)))
                .andExpect(status().isCreated());

        Map<String, String> loginPayload = Map.of(
                "email", "known@example.com",
                "password", "wrongpassword123"
        );

        mockMvc.perform(post("/api/auth/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(loginPayload)))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error", is("Unauthorized")));
    }

    @Test
    @DisplayName("GET /api/auth/me returns 200 OK for valid JWT")
    void testGetCurrentUserWithValidJwtReturns200() throws Exception {
        Map<String, String> registerPayload = Map.of(
                "name", "Session User",
                "email", "session.valid@example.com",
                "password", "password123"
        );

        String responseJson = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(registerPayload)))
                .andExpect(status().isCreated())
                .andReturn()
                .getResponse()
                .getContentAsString();

        String token = objectMapper.readTree(responseJson).get("token").asText();

        mockMvc.perform(get("/api/auth/me")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.email", is("session.valid@example.com")))
                .andExpect(jsonPath("$.name", is("Session User")))
                .andExpect(jsonPath("$.role", is("USER")));
    }

    @Test
    @DisplayName("GET /api/auth/me returns 401 Unauthorized when Authorization header is missing")
    void testGetCurrentUserWithoutTokenReturns401() throws Exception {
        mockMvc.perform(get("/api/auth/me"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    @DisplayName("GET /api/auth/me returns 401 Unauthorized for invalid or expired JWT")
    void testGetCurrentUserWithInvalidOrExpiredJwtReturns401() throws Exception {
        mockMvc.perform(get("/api/auth/me")
                        .header("Authorization", "Bearer invalid.jwt.token"))
                .andExpect(status().isUnauthorized());

        String expiredToken = Jwts.builder()
                .subject("expired@example.com")
                .issuedAt(new Date(System.currentTimeMillis() - 120_000))
                .expiration(new Date(System.currentTimeMillis() - 60_000))
                .signWith(Keys.hmacShaKeyFor(jwtSecret.trim().getBytes(StandardCharsets.UTF_8)))
                .compact();

        mockMvc.perform(get("/api/auth/me")
                        .header("Authorization", "Bearer " + expiredToken))
                .andExpect(status().isUnauthorized());
    }
}
